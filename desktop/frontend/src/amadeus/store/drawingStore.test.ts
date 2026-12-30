/** drawingStore 行为契约:自动保存(防抖落盘)+「关掉重开」种子必须是最新内容。
 *  背景 bug(2026-07-16 用户实报「白板没有自动保存」):persist 曾只推进 source 不推进 scene,
 *  而 load 对 ok 态幂等跳过 → 重开画布种回初次载入的旧场景,看起来就是没保存;
 *  旧种子上再画一笔,落盘还会把磁盘上的新内容盖回去(真数据丢失)。 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { blankDrawing, BLANK_SCENE_JSON, parseDrawing } from '@amadeus-shared/excalidraw/format'
import { readBoard } from '@amadeus-shared/excalidraw/board'
import type { TextWriteResult } from '@amadeus-shared/ipc'
import { textFingerprint } from '@amadeus-shared/writeConflict'

type RootState = { vaultRoot: string | null; onlineVault?: { account: string } }
const vault = vi.hoisted(() => ({ root: '/account-a', listeners: [] as Array<(s: RootState, p: RootState) => void> }))
const onPathGone = vi.hoisted(() => vi.fn<typeof import('./pageStore').onNotePathGone>())
vi.mock('./pageStore', () => ({ onNotePathGone: onPathGone, usePageStore: {
  getState: () => ({ vaultRoot: vault.root }),
  subscribe: (listener: (s: RootState, p: RootState) => void) => { vault.listeners.push(listener); return () => {} },
} }))
function switchRoot(root: string): void {
  const previous = vault.root
  vault.root = root
  for (const listener of vault.listeners) listener({ vaultRoot: root }, { vaultRoot: previous })
}

const REF = '未命名白板.excalidraw.md'
const SCENE2 = JSON.stringify({
  type: 'excalidraw', version: 2, source: 'test',
  elements: [{ id: 'e1', type: 'rectangle' }], appState: { viewBackgroundColor: '#ffffff' },
})

const readDrawing = vi.fn(async () => ({ status: 'ok', path: REF, source: blankDrawing(BLANK_SCENE_JSON) }))
const writeDrawing = vi.fn(async (_path: string, _source: string, _base?: string): Promise<void | TextWriteResult> => undefined)
const report = vi.fn()
let quitSave: () => Promise<boolean | void>
const leave = (): void => {
  const handlers = vi.mocked(window.addEventListener).mock.calls.filter(([event]) => event === 'beforeunload')
  expect(handlers.length).toBeGreaterThan(0)
  for (const [, handler] of handlers) (handler as () => void)()
}

/** api.ts 在模块体读 window.amadeus,drawingStore 模块体挂 beforeunload → 先立桩再动态 import。 */
let extCb: ((p: string) => void) | null = null
let mod: typeof import('./drawingStore')
async function freshStore() {
  vi.resetModules()
  vault.root = '/account-a'
  vault.listeners = []
  extCb = null
  report.mockClear()
  vi.stubGlobal('window', {
    tangu: {
      reportOpenEditors: report,
      onQuitSave: (save: typeof quitSave) => { quitSave = save; return () => {} },
    },
    amadeus: {
      readDrawing,
      writeDrawing,
      onExternalChange: (cb: (p: string) => void) => { extCb = cb; return () => {} },
    },
    addEventListener: vi.fn(),
  })
  mod = await import('./drawingStore')
  return mod.useDrawStore
}

beforeEach(() => {
  vi.useFakeTimers()
  readDrawing.mockClear()
  writeDrawing.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('drawingStore 退出保存', () => {
  beforeEach(async () => {
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(BLANK_SCENE_JSON) })
    const store = await freshStore()
    await store.getState().load(REF, REF)
    expect(report).not.toHaveBeenCalled()
  })

  it('只看过的画布卸载时不登记', async () => {
    await mod.useDrawStore.getState().flush(REF)
    expect(report).not.toHaveBeenCalled()
    expect(writeDrawing).not.toHaveBeenCalled()
  })

  it('连续落笔直到自动保存只报一次有改动和一次已写完', async () => {
    const api = mod.useDrawStore.getState()
    const read = vi.fn(() => SCENE2)
    for (let i = 0; i < 50; i++) api.save(REF, read)
    expect(report.mock.calls).toEqual([[1]])
    expect(read).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(writeDrawing).toHaveBeenCalledOnce()
    expect(report.mock.calls).toEqual([[1], [0]])
  })

  it('第一笔同步登记,写盘期间再画一笔,两笔都写完才报零', async () => {
    const api = mod.useDrawStore.getState()
    let start!: () => void, finish!: () => void
    const started = new Promise<void>(resolve => { start = resolve })
    writeDrawing.mockImplementationOnce(async () => {
      start()
      await new Promise<void>(resolve => { finish = resolve })
    })
    api.save(REF, () => SCENE2)
    expect(report.mock.calls).toEqual([[1]])
    const saving = quitSave()
    await started
    const first = JSON.parse(SCENE2)
    const next = JSON.stringify({ ...first, elements: [...first.elements, { id: 'e2' }] })
    api.save(REF, next)
    expect(report.mock.calls).toEqual([[1]])
    finish()
    await saving
    expect(writeDrawing).toHaveBeenCalledTimes(2)
    expect(api.seedFor(REF)?.elements?.map(e => e.id)).toEqual(['e1', 'e2'])
    expect(report.mock.calls).toEqual([[1], [0]])
  })

  it('删除清掉待写后,已经发出的写仍要等到回包', async () => {
    const api = mod.useDrawStore.getState()
    const pathGone = onPathGone.mock.calls.at(-1)![0]
    let start!: () => void, finish!: () => void
    const started = new Promise<void>(resolve => { start = resolve })
    writeDrawing.mockImplementationOnce(async () => {
      start()
      await new Promise<void>(resolve => { finish = resolve })
    })
    api.save(REF, SCENE2)
    const saving = api.flush(REF)
    await started
    pathGone(REF, 'file', null)
    expect(report.mock.calls).toEqual([[1]])
    const quitting = quitSave()
    finish()
    await Promise.all([saving, quitting])
    expect(writeDrawing).toHaveBeenCalledOnce()
    expect(report.mock.calls).toEqual([[1], [0]])
  })

  it('纸张和工具设置单独登记,写完撤销', async () => {
    const api = mod.useDrawStore.getState()
    const saving = api.setSettings(REF, { paper: 'A4' })
    expect(report.mock.calls).toEqual([[1]])
    await saving
    expect(report.mock.calls).toEqual([[1], [0]])
    void api.setSettings(REF, { tools: { locked: true } })
    expect(report.mock.calls).toEqual([[1], [0], [1]])
    await quitSave()
    expect(report.mock.calls).toEqual([[1], [0], [1], [0]])
    expect(readBoard(writeDrawing.mock.calls[1][1]).tools).toEqual({ locked: true })
  })

  it('挪走不清待写,删除和换库都清掉', async () => {
    const api = mod.useDrawStore.getState()
    const pathGone = onPathGone.mock.calls.at(-1)![0]
    api.save(REF, SCENE2)
    api.save(REF, () => SCENE2)
    void api.setSettings(REF, { tools: { locked: true } })
    pathGone(REF, 'file', 'Moved.excalidraw.md')
    expect(report.mock.calls).toEqual([[1]])
    pathGone('Moved.excalidraw.md', 'file', null)
    expect(report.mock.calls).toEqual([[1], [0]])
    await api.load(REF, REF)
    api.save(REF, SCENE2)
    switchRoot('/other')
    expect(report.mock.calls).toEqual([[1], [0], [1], [0]])
    expect(writeDrawing).not.toHaveBeenCalled()
  })

  it('写入失败仍登记且保留笔画,下次问询可以重试', async () => {
    const api = mod.useDrawStore.getState()
    for (let i = 0; i < 3; i++) writeDrawing.mockRejectedValueOnce(new Error('disk full'))
    api.save(REF, SCENE2)
    expect(await quitSave()).toBe(false)
    expect(writeDrawing).toHaveBeenCalledTimes(3)
    expect(report.mock.calls).toEqual([[1]])
    expect(mod.drawingUnsaved(REF)).toBe(true)
    expect(await quitSave()).toBe(true)
    expect(report.mock.calls).toEqual([[1], [0]])
    expect(parseDrawing(mod.useDrawStore.getState().entries[REF].source!)?.sceneJson).toBe(SCENE2)
  })

  it('上下滚动的画布交笔一次,空闲时不重复冲刷,最后一块卸载才报零', async () => {
    const handOver = vi.fn(() => mod.appendInk(REF, [{ id: 'ink', type: 'freedraw', version: 1 }]))
    const off = mod.registerInkHolder(handOver)
    const other = mod.registerInkHolder(() => {})
    expect(report.mock.calls).toEqual([[1]])
    expect(await quitSave()).toBe(true)
    expect(handOver).toHaveBeenCalledOnce()
    expect(writeDrawing).toHaveBeenCalledOnce()
    expect(mod.useDrawStore.getState().seedFor(REF)?.elements?.[0].id).toBe('ink')
    off()
    expect(report.mock.calls).toEqual([[1]])
    expect(await quitSave()).toBe(true)
    expect(writeDrawing).toHaveBeenCalledOnce()
    other()
    expect(report.mock.calls).toEqual([[1], [0]])
  })
})

describe('drawingStore 关独立窗时的直接写', () => {
  const source = blankDrawing(BLANK_SCENE_JSON)
  beforeEach(async () => {
    vi.stubGlobal('navigator', { userAgent: 'Electron/40' })
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source })
    const store = await freshStore()
    await store.getState().load(REF, REF)
  })

  it('处理函数返回前带原文指纹写一次,同一份画板的别名、草稿和设置合在一起', async () => {
    const api = mod.useDrawStore.getState()
    const alias = 'Alias.excalidraw'
    await api.load('Note.md', alias)
    const flush = vi.spyOn(mod.useDrawStore.getState(), 'flushAll').mockResolvedValue(undefined)
    api.save(REF, SCENE2)
    const draft = vi.fn(() => SCENE2.replace('e1', 'latest'))
    api.save(alias, draft)
    await api.setSettings(REF, { paper: 'A4', tools: { locked: true } })
    leave()
    expect(writeDrawing).toHaveBeenCalledOnce()
    const [path, written, base] = writeDrawing.mock.calls[0]
    expect(path).toBe(REF)
    expect(base).toBe(textFingerprint(source))
    expect(parseDrawing(written)?.sceneJson).toBe(SCENE2.replace('e1', 'latest'))
    expect(readBoard(written)).toMatchObject({ paper: 'A4', tools: { locked: true } })
    expect(flush).toHaveBeenCalledOnce()
    expect(writeDrawing.mock.invocationCallOrder[0]).toBeLessThan(flush.mock.invocationCallOrder[0])
    expect(report.mock.calls).toEqual([[1]])
    expect(mod.useDrawStore.getState().entries[REF].source).toBe(source)
    expect(api.seedFor(alias)?.elements?.[0].id).toBe('latest')
    expect(draft).toHaveBeenCalledTimes(2)
  })

  it('图片页的笔还在画布手里时,关窗当场写一次,常规冲刷读回后不重复添笔', async () => {
    const api = mod.useDrawStore.getState()
    const flush = vi.spyOn(api, 'flushAll')
    const ink = [{ id: 'held', type: 'freedraw', version: 1 }]
    const off = mod.registerInkHolder(() => {
      if (ink.length && mod.appendInk(REF, ink)) ink.length = 0
    })
    expect(mod.drawingUnsaved(REF)).toBe(false)
    leave()
    expect(writeDrawing).toHaveBeenCalledOnce()
    const [path, written, base] = writeDrawing.mock.calls[0]
    expect(path).toBe(REF)
    expect(base).toBe(textFingerprint(source))
    expect(JSON.parse(parseDrawing(written)!.sceneJson).elements).toMatchObject([{ id: 'held', type: 'freedraw' }])
    expect(mod.useDrawStore.getState().entries[REF].source).toBe(source)
    expect(mod.drawingUnsaved(REF)).toBe(true)
    expect(flush).toHaveBeenCalledOnce()
    expect(writeDrawing.mock.invocationCallOrder[0]).toBeLessThan(flush.mock.invocationCallOrder[0])

    // 模拟直接写先落盘,appendInk 排队的预读随后才返回。
    readDrawing.mockResolvedValueOnce({ status: 'ok', path: REF, source: written })
    await flush.mock.results[0].value
    expect(mod.drawingUnsaved(REF)).toBe(false)
    expect(mod.useDrawStore.getState().entries[REF].scene?.elements?.map(e => e.id)).toEqual(['held'])
    off()
    expect(report.mock.calls).toEqual([[1], [0]])
  })

  it('只有设置也带基线,没有笔画就保留原场景', async () => {
    const api = mod.useDrawStore.getState()
    vi.spyOn(api, 'flushAll').mockResolvedValue(undefined)
    await api.setSettings(REF, { tools: { locked: true } })
    leave()
    expect(writeDrawing).toHaveBeenCalledOnce()
    const [, written, base] = writeDrawing.mock.calls[0]
    expect(base).toBe(textFingerprint(source))
    expect(parseDrawing(written)?.sceneJson).toBe(BLANK_SCENE_JSON)
    expect(readBoard(written).tools).toEqual({ locked: true })
  })

  it.each(['非桌面', '没有待写'])('%s 不直接写,照常冲刷', (why) => {
    const api = mod.useDrawStore.getState()
    const flush = vi.spyOn(api, 'flushAll').mockResolvedValue(undefined)
    if (why === '非桌面') {
      vi.stubGlobal('navigator', { userAgent: 'Android' })
      api.save(REF, SCENE2)
    }
    leave()
    expect(writeDrawing).not.toHaveBeenCalled()
    expect(flush).toHaveBeenCalledOnce()
  })

  it('外部已经改动,宿主拒绝直接写,不改盘也不清本地改动', async () => {
    const api = mod.useDrawStore.getState()
    vi.spyOn(api, 'flushAll').mockResolvedValue(undefined)
    const external = source.replace('tags:', 'title: external\ntags:')
    let disk = external
    writeDrawing.mockImplementationOnce(async (_path, next, base) => {
      if (base !== textFingerprint(disk)) return { ok: false, current: disk }
      disk = next
      return { ok: true }
    })
    api.save(REF, SCENE2)
    leave()
    expect(writeDrawing).toHaveBeenCalledOnce()
    await expect(writeDrawing.mock.results[0].value).resolves.toEqual({ ok: false, current: external })
    expect(disk).toBe(external)
    expect(mod.drawingUnsaved(REF)).toBe(true)
  })

  it('直接写抛错且关窗取消,常规冲刷仍能写完', async () => {
    const api = mod.useDrawStore.getState()
    const flush = vi.spyOn(api, 'flushAll')
    writeDrawing.mockRejectedValueOnce(new Error('unavailable'))
    api.save(REF, SCENE2)
    leave()
    expect(writeDrawing).toHaveBeenCalledOnce()
    await flush.mock.results[0].value
    expect(writeDrawing).toHaveBeenCalledTimes(2)
    expect(parseDrawing(mod.useDrawStore.getState().entries[REF].source!)?.sceneJson).toBe(SCENE2)
    expect(report.mock.calls).toEqual([[1], [0]])
  })
})

describe('drawingStore 自动保存', () => {
  it('最后一笔 800ms 后落盘一次,payload=最新场景,且只换 Drawing 段', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    expect(store.getState().entries[REF]?.status).toBe('ok')

    store.getState().save(REF, SCENE2)
    await vi.advanceTimersByTimeAsync(799)
    expect(writeDrawing).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(writeDrawing).toHaveBeenCalledTimes(1)

    const [path, written] = writeDrawing.mock.calls[0] as unknown as [string, string]
    expect(path).toBe(REF)
    expect(parseDrawing(written)?.sceneJson).toBe(SCENE2)
    expect(written).toContain('excalidraw-plugin') // frontmatter 原样保留
    expect(store.getState().entries[REF]?.source).toBe(written)
  })

  it('coalesces pen samples until release, idle, or a reader needs the current ink', async () => {
    const store = await freshStore()
    const api = store.getState()
    await api.load(REF, REF)
    const owner = {}
    const read = vi.fn(() => SCENE2)
    for (let i = 0; i < 60; i++) api.save(REF, read, owner)
    expect(read).not.toHaveBeenCalled()
    expect(api.seedFor(REF)).toEqual(JSON.parse(SCENE2))
    expect(read).toHaveBeenCalledTimes(1)
    api.save(REF, read, owner)
    api.save(REF, SCENE2, owner)
    await vi.advanceTimersByTimeAsync(800)
    expect(read).toHaveBeenCalledTimes(1)
    expect(writeDrawing).toHaveBeenCalledTimes(1)
  })

  it('flushes an unfinished stroke on account exit and on an idle pen', async () => {
    const store = await freshStore()
    const api = store.getState()
    await api.load(REF, REF)
    const read = vi.fn(() => SCENE2)
    api.save(REF, read, {})
    await vi.advanceTimersByTimeAsync(800)
    expect(read).toHaveBeenCalledTimes(1)
    expect(writeDrawing).toHaveBeenCalledTimes(1)
    const next = SCENE2.replace('e1', 'e2')
    api.save(REF, () => next, {})
    await api.flushAll(true)
    expect(writeDrawing).toHaveBeenCalledTimes(2)
    expect(api.seedFor(REF)?.elements).toEqual(JSON.parse(next).elements)
  })

  it('retains an unfinished stroke when another embed reports an unchanged scene', async () => {
    const store = await freshStore()
    const api = store.getState()
    await api.load(REF, REF)
    api.save(REF, () => SCENE2, {})
    api.save(REF, BLANK_SCENE_JSON, {})
    await api.flush(REF)
    expect(api.seedFor(REF)).toEqual(JSON.parse(SCENE2))
  })

  it('deduplicates the live canvas echo before reporting strict flush failure', async () => {
    const store = await freshStore()
    const api = store.getState()
    await api.load(REF, REF)
    const owner = {}
    mod.registerDrawingApplier(REF, () => api.save(REF, () => SCENE2, owner))
    api.save(REF, () => SCENE2, owner)
    await expect(api.flushAll(true)).resolves.toBeUndefined()
    expect(writeDrawing).toHaveBeenCalledTimes(1)
  })

  it('落盘后 scene/seedFor 跟进到最新 —— 重开画布不得回到旧内容(回归)', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    store.getState().save(REF, SCENE2)
    await vi.advanceTimersByTimeAsync(800)

    const scene = store.getState().entries[REF]?.scene as { elements?: Array<{ id: string }> }
    expect(scene?.elements?.[0]?.id).toBe('e1') // 修前:停在 BLANK(elements 空)
    const seed = store.getState().seedFor(REF) as { elements?: Array<{ id: string }> }
    expect(seed?.elements?.[0]?.id).toBe('e1')
  })

  it('防抖窗内(尚未落盘)seedFor 也拿 pending 最新场景', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    store.getState().save(REF, SCENE2)
    const seed = store.getState().seedFor(REF) as { elements?: Array<{ id: string }> }
    expect(seed?.elements?.[0]?.id).toBe('e1')
    expect(writeDrawing).not.toHaveBeenCalled()
  })

  it('flush(画布卸载):立即落盘并清计时器,不再二次写', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    store.getState().save(REF, SCENE2)
    await store.getState().flush(REF)
    expect(writeDrawing).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1600)
    expect(writeDrawing).toHaveBeenCalledTimes(1) // 计时器已清,pending 已消费
  })
})

/** 跨端同步:白板曾是「整文件后写胜」,两端同时开着就互相覆盖(2026-07-16 用户实报)。 */
const elL = { id: 'L', version: 1, versionNonce: 1, index: 'a0', type: 'line' }
const elR = { id: 'R', version: 1, versionNonce: 1, index: 'a1', type: 'line' }
const sceneOf = (els: unknown[]): string =>
  JSON.stringify({ type: 'excalidraw', version: 2, source: 'test', elements: els, appState: {}, files: {} })

describe('drawingStore 跨端同步(元素级合并)', () => {
  it('save 与盘面一致 → 不写(视口/选择级 onChange 与合并回声的空转)', async () => {
    const store = await freshStore()
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elL])) })
    await store.getState().load(REF, REF)
    store.getState().save(REF, sceneOf([elL])) // 与载入态逐字节相同
    await vi.advanceTimersByTimeAsync(1600)
    expect(writeDrawing).not.toHaveBeenCalled()
  })

  it('外部变更:远端元素并入种子、活画布 applier 收到远端场景,无本地增量不回写', async () => {
    const store = await freshStore()
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elL])) })
    await store.getState().load(REF, REF)
    const seen: unknown[] = []
    const off = mod.registerDrawingApplier(REF, (r) => seen.push(r))

    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elL, elR])) })
    extCb!(REF)
    await vi.advanceTimersByTimeAsync(0)

    expect(seen).toHaveLength(1)
    const scene = store.getState().entries[REF]?.scene as { elements?: Array<{ id: string }> }
    expect(scene?.elements?.map((e) => e.id)).toEqual(['L', 'R'])
    // 画布应用合并后的回声 onChange(内容与盘面一致)→ 去重,不写盘
    store.getState().save(REF, sceneOf([elL, elR]))
    await vi.advanceTimersByTimeAsync(1600)
    expect(writeDrawing).not.toHaveBeenCalled()
    off()
  })

  it('persist 写前预读:防抖窗内文件被别的端改过 → 落盘的是元素并集,不盲盖', async () => {
    const store = await freshStore()
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(BLANK_SCENE_JSON) })
    await store.getState().load(REF, REF)
    store.getState().save(REF, sceneOf([elL]))
    // 落盘前,对面写入了 R
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elR])) })
    await vi.advanceTimersByTimeAsync(800)

    expect(writeDrawing).toHaveBeenCalledTimes(1)
    const [, written] = writeDrawing.mock.calls[0] as unknown as [string, string]
    const payload = JSON.parse(parseDrawing(written)!.sceneJson) as { elements: Array<{ id: string }> }
    expect(payload.elements.map((e) => e.id)).toEqual(['L', 'R'])
  })
})

describe('drawingStore account transition barrier', () => {
  it('strict flush rejects failed persistence and keeps the latest scene available to retry', async () => {
    const store = await freshStore()
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(BLANK_SCENE_JSON) })
    await store.getState().load(REF, REF)
    writeDrawing.mockRejectedValueOnce(new Error('Disk full'))
    store.getState().save(REF, SCENE2)
    await expect(store.getState().flushAll(true)).rejects.toThrow()
    expect((store.getState().seedFor(REF) as any).elements[0].id).toBe('e1')
    await store.getState().flushAll(true)
    expect(parseDrawing(store.getState().entries[REF].source!)?.sceneJson).toBe(SCENE2)
  })

  it('strict flush includes a write that has already consumed its debounce timer', async () => {
    const store = await freshStore()
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(BLANK_SCENE_JSON) })
    await store.getState().load(REF, REF)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    writeDrawing.mockImplementationOnce(async () => { await gate })
    store.getState().save(REF, SCENE2)
    await vi.advanceTimersByTimeAsync(800)
    let done = false
    const barrier = store.getState().flushAll(true).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(1)
    const early = done
    release()
    await barrier
    expect(early).toBe(false)
    expect(parseDrawing(store.getState().entries[REF].source!)?.sceneJson).toBe(SCENE2)
  })
})


describe('drawingStore account-owned caches', () => {
  it('does not reuse a drawing when the online account changes under the same root', async () => {
    const store = await freshStore()
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elL])) })
    await store.getState().load(REF, REF)
    for (const listener of vault.listeners) listener(
      { vaultRoot: vault.root, onlineVault: { account: 'B' } },
      { vaultRoot: vault.root, onlineVault: { account: 'A' } },
    )
    expect(store.getState().seedFor(REF)).toBeNull()
  })

  it('same-named drawings in A and B load their own scenes and never merge A into B', async () => {
    const store = await freshStore()
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elL])) })
    await store.getState().load(REF, REF)
    await store.getState().flushAll(true)
    switchRoot('/account-b')
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elR])) })
    await store.getState().load(REF, REF)
    const seed = store.getState().seedFor(REF) as { elements: Array<{ id: string }> }
    expect(seed.elements.map((e) => e.id)).toEqual(['R'])
    const edited = { ...elR, version: 2 }
    store.getState().save(REF, sceneOf([edited]))
    await store.getState().flushAll(true)
    const last = writeDrawing.mock.calls.at(-1) as unknown as [string, string]
    expect(JSON.parse(parseDrawing(last[1])!.sceneJson).elements.map((e: { id: string }) => e.id)).toEqual(['R'])
    switchRoot('/account-a')
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elL])) })
    await store.getState().load(REF, REF)
    expect((store.getState().seedFor(REF) as any).elements.map((e: any) => e.id)).toEqual(['L'])
  })

  it('an A read completing after B has loaded cannot replace B’s same-named cache entry', async () => {
    const store = await freshStore()
    let release!: (value: { status: string; path: string; source: string }) => void
    readDrawing.mockImplementationOnce(() => new Promise((r) => { release = r }))
    const oldRead = store.getState().reload(REF, REF)
    switchRoot('/account-b')
    readDrawing.mockResolvedValue({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elR])) })
    await store.getState().load(REF, REF)
    release({ status: 'ok', path: REF, source: blankDrawing(sceneOf([elL])) })
    await oldRead
    expect((store.getState().seedFor(REF) as any).elements.map((e: any) => e.id)).toEqual(['R'])
  })
})

describe('release:把翻远了的页从内存里放掉', () => {
  it('写完了才放;放掉后再载入会重新读盘', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    store.getState().save(REF, SCENE2)
    store.getState().release(REF)
    expect(store.getState().entries[REF]?.status).toBe('ok') // 还没落盘
    await store.getState().flush(REF)
    store.getState().release(REF)
    expect(store.getState().entries).toEqual({})
    readDrawing.mockClear()
    await store.getState().load(REF, REF)
    expect(readDrawing).toHaveBeenCalledTimes(1)
  })

  it('还开着、或有笔记嵌着它时不放', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    const [one, two] = [mod.holdDrawing(REF), mod.holdDrawing(REF)] // 两块画布都挂着,引擎还没装好
    one()
    store.getState().release(REF)
    expect(store.getState().entries[REF]).toBeTruthy()
    two()
    const off = mod.registerDrawingApplier(REF, () => {})
    store.getState().release(REF)
    expect(store.getState().entries[REF]).toBeTruthy()
    off()
    await store.getState().load('笔记/a.md', '未命名白板.excalidraw')
    store.getState().release(REF)
    expect(store.getState().entries['未命名白板.excalidraw']?.status).toBe('ok')
    expect(store.getState().entries[REF]?.status).toBe('ok')
  })
})

describe('写在没有画布的页上的笔', () => {
  beforeEach(() => { readDrawing.mockReset().mockImplementation(async () => ({ status: 'ok', path: REF, source: blankDrawing(BLANK_SCENE_JSON) })) })
  const stroke = (id: string, index = 'a0') => ({ id, type: 'freedraw', version: 3, index })
  const written = (): { id: string; index?: unknown }[] => JSON.parse(parseDrawing((writeDrawing.mock.calls.at(-1) as unknown as [string, string])[1])!.sceneJson).elements

  it('当场接在已有内容后面并写下去;给第二遍不变', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    store.getState().save(REF, SCENE2)
    expect(mod.appendInk(REF, [stroke('i1'), stroke('i2')])).toBe(true)
    expect(mod.drawingUnsaved(REF)).toBe(true)
    await vi.runAllTimersAsync()
    expect(written().map((e) => e.id)).toEqual(['e1', 'i1', 'i2'])
    expect(written()[1].index).toBeNull()
    const times = writeDrawing.mock.calls.length
    expect(mod.appendInk(REF, [stroke('i2')])).toBe(true)
    await vi.runAllTimersAsync()
    expect(writeDrawing.mock.calls.length).toBe(times)
  })

  it('睡着的画布同一刻收到:它下次整份存场景不会把这几笔冲掉', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    const got = vi.fn()
    mod.registerDrawingApplier(REF, got)
    mod.appendInk(REF, [stroke('i1')])
    expect(got).toHaveBeenCalledTimes(1)
    expect(got.mock.calls[0][0].elements.map((e: { id: string }) => e.id)).toEqual(['i1'])
  })

  it('写着的时候盘上又多了别人的:两边都在', async () => {
    const store = await freshStore()
    await store.getState().load(REF, REF)
    readDrawing.mockResolvedValueOnce({ status: 'ok', path: REF, source: blankDrawing(SCENE2) })
    mod.appendInk(REF, [stroke('i1')])
    await vi.runAllTimersAsync()
    expect(written().map((e) => e.id).sort()).toEqual(['e1', 'i1'])
  })

  it('没读进来、坏档:不收,一个字节也不写', async () => {
    const store = await freshStore()
    expect(mod.appendInk(REF, [stroke('i1')])).toBe(false)
    readDrawing.mockResolvedValueOnce({ status: 'ok', path: REF, source: '# not a drawing' })
    await store.getState().load(REF, REF)
    expect(mod.appendInk(REF, [stroke('i1')])).toBe(false)
    await vi.runAllTimersAsync()
    expect(writeDrawing).not.toHaveBeenCalled()
  })
})

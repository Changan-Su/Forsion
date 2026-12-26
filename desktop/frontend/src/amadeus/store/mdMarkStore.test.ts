// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { transform } from 'sucrase'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NoteMarkQuery } from '@amadeus-shared/ipc'
import { parseMdMarks, type MdMark } from '@amadeus-shared/mdMarks'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { composeFm } from '../unified/fm'
import { fromDisk, toDisk } from '../unified/eol'
import { announceUnifiedWrite, registerUnifiedPipe } from '../unified/lifecycle'

const listMarks = vi.fn<(note?: NoteMarkQuery) => Promise<MdMark[]>>()
vi.mock('../api', () => ({ amadeus: { get listMarks() { return listMarks } } }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const { usePageStore } = await import('./pageStore')
const { useMdMarkStore, watchMdMarks } = await import('./mdMarkStore')

describe('mdMarkStore 模块级副作用', () => {
  it('结构变更订阅还在(新建/删除/改名别的笔记时也要重拉)', () => {
    const src = readFileSync(resolve(__dirname, 'mdMarkStore.ts'), 'utf8')
    expect(src).toMatch(/amadeus\?\.onStructureChange\?\.\(\(\) => \{ void useMdMarkStore\.getState\(\)\.load\(\) \}\)/)
  })
})

const note = { vaultRoot: 'Notes', path: 'Work.md' }
const task = parseMdMarks('- [ ] Work @2026-10-02', note.path, 'Work')
const event = parseMdMarks('Meeting @2026-10-01', 'Other.md', 'Other')

// 和 writeFailures.test 一样，单独运行编辑器的保存和卸载函数，保留真实的保存成功回调。
function editor(writeTextFile: () => Promise<unknown>) {
  const src = readFileSync(resolve(__dirname, '../unified/UnifiedPage.tsx'), 'utf8').replace(/\r\n/g, '\n')
  const save = src.slice(src.indexOf('  const noteWriteOk ='), src.indexOf('  /** 从编辑器 doc 派生'))
  const leave = src.slice(src.indexOf('    const flush = (): void => {\n      syncFromEditor()'), src.indexOf('    const onUnload ='))
  const pipe = { fm: '', body: task[0].raw, lastSaved: 'Draft', eol: '\n', pending: true, writing: 0, chain: Promise.resolve() }
  const script = transform(`${save}\n${leave}\n({ writeNow, flush })`, { transforms: ['typescript'] }).code
  const actions = runInNewContext(script, {
    ...note, pipe, useMdMarkStore, announceUnifiedWrite, amadeus: { writeTextFile }, composeFm, fromDisk, toDisk, textFingerprint,
    scoped: { getState: () => ({ bumpLinkGraph() {} }) },
    isPristine: () => false, syncFromEditor() {}, flushPropDrafts() {}, stashDraft() {}, settleUnsaved() {}, noteWriteFailed() {},
  }) as { writeNow(): Promise<void>; flush(): void }
  return { ...actions, pipe }
}

describe('v4 笔记保存后的标记投影', () => {
  const flushSave = vi.fn(async () => {})
  beforeEach(async () => {
    vi.useFakeTimers()
    usePageStore.setState({ vaultRoot: note.vaultRoot, activePage: null, activeNotePath: note.path, flushSave })
    listMarks.mockReset().mockResolvedValueOnce(event)
    await useMdMarkStore.getState().load()
    listMarks.mockClear()
    flushSave.mockClear()
  })
  afterEach(() => { vi.useRealTimers() })

  it('离开时写入尚未完成，回执到达后刷新原笔记，视图和插件共用一次读取', async () => {
    const otherFlush = vi.fn(async () => {})
    const dispose = registerUnifiedPipe({ path: 'Other.md', flush: otherFlush, retire() {} })
    const seen = vi.fn()
    const off = watchMdMarks(seen)
    try {
      listMarks.mockResolvedValueOnce(event)
      await vi.runAllTimersAsync()
      listMarks.mockClear()
      flushSave.mockClear()
      let finish!: () => void
      const page = editor(() => new Promise<void>(resolve => { finish = resolve }))
      page.flush()
      usePageStore.setState({ activeNotePath: 'Other.md' })
      await vi.runAllTimersAsync()
      expect(listMarks).not.toHaveBeenCalled()
      listMarks.mockResolvedValueOnce(task)
      finish()
      await page.pipe.chain
      await vi.runAllTimersAsync()
      expect(listMarks).toHaveBeenCalledExactlyOnceWith(note)
      expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
      expect(seen).toHaveBeenLastCalledWith([...event, ...task], true)
      expect(otherFlush).not.toHaveBeenCalled()
      expect(flushSave).not.toHaveBeenCalled()
    } finally { off(); dispose() }
  })

  it('原地自动保存也刷新，写入失败不读，移除最后一个标记只清这一篇', async () => {
    const write = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({ ok: true })
    const page = editor(write)
    await page.writeNow()
    expect(listMarks).not.toHaveBeenCalled()
    listMarks.mockResolvedValueOnce(task).mockResolvedValueOnce([])
    await page.writeNow()
    await vi.runAllTimersAsync()
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
    page.pipe.body = 'Done'
    await page.writeNow()
    await vi.runAllTimersAsync()
    expect(useMdMarkStore.getState().marks).toEqual(event)
    expect(listMarks).toHaveBeenCalledTimes(2)
  })

  it('版本不符被拒写，即使盘上内容相同也不发本次保存通知', async () => {
    const page = editor(async () => ({ ok: false, current: composeFm('', task[0].raw) }))
    await page.writeNow()
    expect(page.pipe.pending).toBe(false)
    expect(listMarks).not.toHaveBeenCalled()
  })

  it('旧宿主返回全库时不重复添加其他笔记，读取失败保留已有标记', async () => {
    const { load } = useMdMarkStore.getState()
    listMarks.mockResolvedValueOnce([...event, ...task]).mockRejectedValueOnce(new Error('Offline'))
    await load(note)
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
    await load(note)
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
  })

  it('同篇两次读取只认最新结果，不丢另一篇同时保存的改动', async () => {
    const { load } = useMdMarkStore.getState()
    let finish!: (marks: MdMark[]) => void
    listMarks.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce([]).mockResolvedValueOnce(task)
    const old = load(note)
    await Promise.all([load({ ...note, path: 'Other.md' }), load(note)])
    finish([])
    await old
    expect(useMdMarkStore.getState().marks).toEqual(task)
  })

  it('换库后丢弃旧库在途的标记和迟到的保存通知', async () => {
    const { load } = useMdMarkStore.getState()
    let finish!: (marks: MdMark[]) => void
    listMarks.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const old = load(note)
    usePageStore.setState({ vaultRoot: 'Other' })
    finish(task)
    await old
    await load(note)
    expect(listMarks).toHaveBeenCalledTimes(1)
    expect(useMdMarkStore.getState().marks).toEqual(event)
  })

  it('新库尚未加载时，首次保存拉取完整投影，不冲写活动面板', async () => {
    usePageStore.setState({ vaultRoot: 'Other' })
    listMarks.mockResolvedValueOnce(task)
    await useMdMarkStore.getState().load({ ...note, vaultRoot: 'Other' })
    expect(listMarks).toHaveBeenCalledExactlyOnceWith()
    expect(flushSave).not.toHaveBeenCalled()
    expect(useMdMarkStore.getState().marks).toEqual(task)
  })

  it('首次加载还在等 v3 落盘时，v4 保存不能抢先读旧索引并丢掉 v3 的结果', async () => {
    usePageStore.setState({ vaultRoot: 'Other', activePage: 'Other.md' })
    let finish!: () => void
    flushSave.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    const { load } = useMdMarkStore.getState()
    const first = load()
    const saved = load({ ...note, vaultRoot: 'Other' })
    expect(listMarks).not.toHaveBeenCalled()
    listMarks.mockResolvedValueOnce([...event, ...task])
    finish()
    await Promise.all([first, saved])
    expect(listMarks).toHaveBeenCalledExactlyOnceWith()
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
  })

  it('整库读取途中保存，保留其他笔记，迟到的旧快照不能覆盖新标记', async () => {
    const { load } = useMdMarkStore.getState()
    let finish!: (marks: MdMark[]) => void
    listMarks.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce([...event, ...task])
    const old = load()
    await vi.runAllTimersAsync()
    await load(note)
    finish(event)
    await old
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
    expect(flushSave).toHaveBeenCalledTimes(1)
  })
})

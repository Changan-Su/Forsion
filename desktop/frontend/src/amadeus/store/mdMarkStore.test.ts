// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AmadeusApi, NoteMarkQuery } from '@amadeus-shared/ipc'
import { findMarkLine, parseMdMarks, type MdMark } from '@amadeus-shared/mdMarks'
import { VaultIndex } from '../../../../electron/amadeus/fs/vaultIndex'
import { VaultManager } from '../../../../electron/amadeus/fs/vaultManager'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { holdUnifiedPath, registerUnifiedPipe } from '../unified/lifecycle'
import { getBridgeShell, installBridgeShell } from '../bridgeShell'

const listMarks = vi.fn<(note?: NoteMarkQuery) => Promise<MdMark[]>>()
const write = vi.fn()
const rename = vi.fn()
const patch = vi.fn<NonNullable<AmadeusApi['patchMark']>>(async () => true)
const warn = vi.fn()
let peerSaved: ((note: NoteMarkQuery) => void) | undefined
vi.mock('../api', () => ({ amadeus: {
  get listMarks() { return listMarks },
  get patchMark() { return patch },
  get writeTextFile() { return write },
  get renamePageFile() { return rename },
  listPages: async () => ['Next.md'],
  readTextFile: async () => 'Draft',
  onPeerNoteSaved(cb: typeof peerSaved) { peerSaved = cb },
} }))
vi.mock('../../stores/notificationStore', async (original) => ({
  ...await original<typeof import('../../stores/notificationStore')>(), notifyApp: (...args: unknown[]) => warn(...args),
}))
vi.mock('../blocks/markdown/MarkdownBlock', async (original) => ({
  ...await original<typeof import('../blocks/markdown/MarkdownBlock')>(),
  MilkdownInner: ({ initial, onChange }: { initial: string; onChange(text: string): void }) =>
    createElement('textarea', { id: 'body', defaultValue: initial, onInput: (e: FormEvent<HTMLTextAreaElement>) => onChange(e.currentTarget.value) }),
}))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const { usePageStore } = await import('./pageStore')
const { useMdMarkStore, watchMdMarks, findMdMark, patchMark, markKey } = await import('./mdMarkStore')
const { UnifiedPage } = await import('../unified/UnifiedPage')

describe('mdMarkStore 模块级副作用', () => {
  it('结构变更订阅还在(新建/删除/改名别的笔记时也要重拉)', () => {
    const src = readFileSync(resolve(__dirname, 'mdMarkStore.ts'), 'utf8')
    expect(src).toMatch(/amadeus\?\.onStructureChange\?\.\(\(\) => \{ void useMdMarkStore\.getState\(\)\.load\(\) \}\)/)
  })
})

const note = { vaultRoot: 'Notes', path: 'Work.md' }
const task = parseMdMarks('- [ ] Work @2026-10-02', note.path, 'Work')
const event = parseMdMarks('Meeting @2026-10-01', 'Other.md', 'Other')

// 仅替换富文本输入控件，切页、计时器、移动交接和保存回调都由 UnifiedPage 驱动。
async function mountPage() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = async (path: string) => {
    await act(async () => { root.render(createElement(UnifiedPage, { key: path, path, initial: 'Draft', compact: true })) })
  }
  await render(note.path)
  return {
    render,
    unmount: async () => { await act(async () => { root.unmount() }) },
    edit: async (text: string) => {
      const input = host.querySelector<HTMLTextAreaElement>('#body')!
      await act(async () => {
        input.value = text
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    },
    rename: async () => {
      const title = host.querySelector<HTMLTextAreaElement>('.amx-title-input')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(title, 'Next')
        title.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        title.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
        await vi.dynamicImportSettled()
      })
    },
    autosave: async () => { await act(async () => { await vi.advanceTimersByTimeAsync(1000) }) },
  }
}

describe('v4 笔记保存后的标记投影', () => {
  const flushSave = vi.fn(async () => {})
  beforeEach(async () => {
    vi.useFakeTimers()
    write.mockReset().mockResolvedValue({ ok: true })
    patch.mockReset()
    warn.mockClear()
    usePageStore.setState({ vaultRoot: note.vaultRoot, activePage: null, activeNotePath: note.path, flushSave })
    listMarks.mockReset().mockResolvedValueOnce(event)
    await useMdMarkStore.getState().load()
    listMarks.mockClear()
    flushSave.mockClear()
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it.each(['移动', '改名'])('%s期间输入的待办在补写成功后只刷新新路径', async mode => {
    const page = await mountPage()
    const path = 'Next.md'
    let complete!: (path: string) => void
    if (mode === '改名') rename.mockReturnValueOnce(new Promise<string>(resolve => { complete = resolve }))
    try {
      const release = mode === '移动' ? await holdUnifiedPath(note.path) : undefined
      if (!release) {
        await page.rename()
        expect(rename).toHaveBeenCalledWith(note.path, 'Next')
      }
      await page.edit(task[0].raw)
      expect(listMarks).not.toHaveBeenCalled()
      listMarks.mockResolvedValueOnce(parseMdMarks(task[0].raw, path, 'Next'))
      await act(async () => {
        if (release) await release(path)
        else complete(path)
      })
      expect(write).toHaveBeenCalledExactlyOnceWith(path, task[0].raw, { base: textFingerprint('Draft') })
      expect(listMarks).toHaveBeenCalledExactlyOnceWith({ ...note, path })
      expect(useMdMarkStore.getState().marks).toContainEqual(expect.objectContaining({ path, text: 'Work' }))
    } finally { await page.unmount() }
  })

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
      const page = await mountPage()
      try {
        write.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
        await page.edit(task[0].raw)
        expect(write).not.toHaveBeenCalled()
        await page.render('Other.md')
        usePageStore.setState({ activeNotePath: 'Other.md' })
        expect(write).toHaveBeenCalledExactlyOnceWith(note.path, task[0].raw, { base: textFingerprint('Draft') })
        expect(listMarks).not.toHaveBeenCalled()
        listMarks.mockResolvedValueOnce(task)
        await act(async () => { finish() })
        expect(listMarks).toHaveBeenCalledExactlyOnceWith(note)
        expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
        expect(seen).toHaveBeenLastCalledWith([...event, ...task], true)
        expect(otherFlush).not.toHaveBeenCalled()
        expect(flushSave).not.toHaveBeenCalled()
      } finally { await page.unmount() }
    } finally { off(); dispose() }
  })

  it('自动保存后刷新，移除最后一个标记只清这一篇', async () => {
    const page = await mountPage()
    let disk = 'Draft'
    write.mockImplementation(async (_path, body) => { disk = body; return { ok: true } })
    listMarks.mockImplementation(async () => parseMdMarks(disk, note.path, 'Work'))
    try {
      await page.edit(task[0].raw)
      expect(write).not.toHaveBeenCalled()
      await page.autosave()
      expect(write).toHaveBeenCalledExactlyOnceWith(note.path, task[0].raw, { base: textFingerprint('Draft') })
      expect(listMarks).toHaveBeenCalledExactlyOnceWith(note)
      expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
      await page.edit('Done')
      await page.autosave()
      expect(useMdMarkStore.getState().marks).toEqual(event)
      expect(listMarks).toHaveBeenCalledTimes(2)
    } finally { await page.unmount() }
  })

  it.each(['版本不符', '写入失败'])('%s时不发送保存通知', async mode => {
    const page = await mountPage()
    if (mode === '版本不符') write.mockResolvedValueOnce({ ok: false, current: task[0].raw })
    else write.mockRejectedValue(Error('Offline'))
    try {
      await page.edit(task[0].raw)
      await page.autosave()
      expect(write).toHaveBeenCalledOnce()
      expect(listMarks).not.toHaveBeenCalled()
    } finally { await page.unmount() }
  })

  it('旧宿主返回全库时不重复添加其他笔记，读取失败保留已有标记', async () => {
    const { load } = useMdMarkStore.getState()
    listMarks.mockResolvedValueOnce([...event, ...task]).mockRejectedValueOnce(new Error('Offline'))
    await load(note)
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
    await load(note)
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
    listMarks.mockResolvedValueOnce(null as never)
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
    expect(useMdMarkStore.getState()).toMatchObject({ marks: [], ready: false })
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

  it('另一窗口保存只刷新同库的对应笔记', async () => {
    listMarks.mockResolvedValueOnce(task)
    peerSaved!({ ...note, vaultRoot: 'Elsewhere' })
    peerSaved!(note)
    await vi.runAllTimersAsync()
    expect(listMarks).toHaveBeenCalledExactlyOnceWith(note)
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
    expect(flushSave).not.toHaveBeenCalled()
  })

  it('换桥后旧的跨窗通知失效，切回本机时重新订阅', async () => {
    const { amadeus } = await import('../api')
    const subscribe = vi.fn<NonNullable<AmadeusApi['onPeerNoteSaved']>>(() => vi.fn())
    const win: { amadeus?: AmadeusApi; amadeusLocal: AmadeusApi } = { amadeusLocal: { ...amadeus, onPeerNoteSaved: subscribe } }
    installBridgeShell(win)
    const shell = getBridgeShell(win)!
    const listener = vi.fn()
    const off = win.amadeus!.onPeerNoteSaved!(listener)
    const late = subscribe.mock.calls[0][0]
    shell.replace({ ...amadeus, onPeerNoteSaved: undefined })
    shell.replace(win.amadeusLocal)
    late(note)
    expect(listener).not.toHaveBeenCalled()
    subscribe.mock.calls[1][0](note)
    expect(listener).toHaveBeenCalledExactlyOnceWith(note)
    off()
  })

  it('等 v3 保存时收到的通知在整库读取失败后仍会刷新，保留其他笔记', async () => {
    const { load } = useMdMarkStore.getState()
    listMarks.mockRejectedValueOnce(Error('Offline')).mockResolvedValueOnce(task)
    await Promise.all([load(), load(note)])
    expect(listMarks.mock.calls).toEqual([[], [note]])
    expect(useMdMarkStore.getState()).toMatchObject({ marks: [...event, ...task], ready: true })
  })

  it('全库读取失败不会作废仍在途的单篇结果', async () => {
    const { load } = useMdMarkStore.getState()
    let finish!: (marks: MdMark[]) => void
    listMarks.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockRejectedValueOnce(Error('Offline'))
    const saved = load(note)
    await load()
    finish(task)
    await saved
    expect(useMdMarkStore.getState().marks).toEqual([...event, ...task])
  })

  it('初次全库读取失败后，等待期间的保存只重试一次完整查询', async () => {
    usePageStore.setState({ vaultRoot: 'Work' })
    const { load } = useMdMarkStore.getState()
    listMarks.mockRejectedValueOnce(Error('Offline')).mockResolvedValueOnce([...event, ...task])
    await Promise.all([load(), load({ vaultRoot: 'Work', path: note.path }), load({ vaultRoot: 'Work', path: event[0].path })])
    expect(listMarks.mock.calls).toEqual([[], []])
    expect(useMdMarkStore.getState()).toMatchObject({ ready: true, marks: [...event, ...task] })
  })

  it('新查询失败仍能接收先前的完整结果，且保留快照发出后清掉的单篇', async () => {
    const { load } = useMdMarkStore.getState()
    let finish!: (marks: MdMark[]) => void
    listMarks.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce([]).mockRejectedValueOnce(Error('Offline'))
    const full = load()
    await vi.runAllTimersAsync()
    await load({ ...note, path: event[0].path })
    await load()
    finish([...event, ...task])
    await full
    expect(useMdMarkStore.getState().marks).toEqual(task)
  })

  it('换库后首次查询失败时不展示或回写旧标记，插件保持未就绪', async () => {
    const seen = vi.fn()
    const off = watchMdMarks(seen)
    try {
      usePageStore.setState({ vaultRoot: 'Work' })
      listMarks.mockRejectedValueOnce(Error('Offline')).mockRejectedValueOnce(Error('Offline'))
      await useMdMarkStore.getState().load({ ...note, vaultRoot: 'Work' })
      expect(findMdMark(markKey(event[0]))).toBeUndefined()
      expect(patchMark(event[0], { due: '2026-11-01' })).toBe(false)
      await vi.advanceTimersByTimeAsync(500)
      expect(patch).not.toHaveBeenCalled()
      expect(seen).toHaveBeenLastCalledWith([], false)
      expect(useMdMarkStore.getState().ready).toBe(false)
    } finally { off() }
  })

  it('换库时每次发布都只含当前库的标记，同路径同原文的旧操作无效', async () => {
    const seen: MdMark[][] = []
    const off = useMdMarkStore.subscribe(st => { seen.push(st.marks) })
    try {
      usePageStore.setState({ vaultRoot: 'Work' })
      const next = [{ ...event[0], heading: 'Other' }]
      listMarks.mockResolvedValueOnce(next)
      await useMdMarkStore.getState().load()
      expect(seen.flat()).toEqual(next)
      expect(patchMark(event[0], { due: '2026-11-01' })).toBe(false)
      await vi.advanceTimersByTimeAsync(500)
      expect(patch).not.toHaveBeenCalled()
    } finally { off() }
  })

  it('切走再切回同一个库也不接受旧的查询或等待 v3 保存的回写', async () => {
    let finish!: (marks: MdMark[]) => void
    let release!: () => void
    listMarks.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const stale = useMdMarkStore.getState().load(note)
    flushSave.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve }))
    expect(patchMark(event[0], { due: '2026-11-01' })).toBe(true)
    await vi.advanceTimersByTimeAsync(401)
    usePageStore.setState({ vaultRoot: 'Other' })
    usePageStore.setState({ vaultRoot: note.vaultRoot })
    finish(task)
    await stale
    release()
    await vi.runAllTimersAsync()
    expect(patch).not.toHaveBeenCalled()
    expect(useMdMarkStore.getState()).toMatchObject({ marks: [], ready: false, overlay: {} })
  })

  it('同名待办换行后撤销无法定位的覆盖，不按原行号勾选', async () => {
    const { load } = useMdMarkStore.getState()
    const lines = [task[0].raw, '- [ ] Work @2026-10-03']
    const before = parseMdMarks(lines.join('\n'), note.path, 'Work')
    const after = parseMdMarks(lines.reverse().join('\n'), note.path, 'Work')
    listMarks.mockResolvedValueOnce(before).mockResolvedValueOnce(after)
    await load(note)
    expect(patchMark(before[0], { checked: true })).toBe(true)
    await load(note)
    await vi.advanceTimersByTimeAsync(500)
    expect(patch).not.toHaveBeenCalled()
    expect(useMdMarkStore.getState().overlay).toEqual({})
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }))
  })

  it('同名待办未换行时仍按原文勾选，成功后的重读不误报失败', async () => {
    const lines = [task[0].raw, '- [ ] Work @2026-10-03'].join('\n')
    const before = parseMdMarks(lines, note.path, 'Work')
    const after = parseMdMarks(lines.replace('[ ]', '[x]'), note.path, 'Work')
    listMarks.mockResolvedValueOnce(before).mockResolvedValueOnce(after)
    await useMdMarkStore.getState().load(note)
    expect(patchMark(before[0], { checked: true })).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(patch).toHaveBeenCalledExactlyOnceWith(note.path, before[0].raw, 0, after[0].raw)
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([{ due: '2026-10-04' }, { checked: true }])('防抖期间同名待办在别的标题下重建，撤回 %j 并提示', async change => {
    let file = '# A\n- [ ] Work @2026-10-02'
    listMarks.mockImplementation(async () => parseMdMarks(file, note.path, 'Work'))
    patch.mockImplementationOnce(async (_, raw, occ, next) => {
      const at = findMarkLine(file, raw, occ)
      if (at < 0) return false
      const lines = file.split('\n')
      lines[at] = next
      file = lines.join('\n')
      return true
    })
    const { load } = useMdMarkStore.getState()
    await load(note)
    expect(patchMark(findMdMark('Work.md:2')!, change)).toBe(true)
    const replacement = '# B\n- [ ] Work @2026-10-05'
    file = replacement
    await load(note)
    await vi.advanceTimersByTimeAsync(401)
    expect(file).toBe(replacement)
    expect(patch).not.toHaveBeenCalled()
    expect(useMdMarkStore.getState().overlay).toEqual({})
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }))
  })

  it.each(['', '\n- [ ] Work @2026-10-03'])('一篇读取失败，单篇和整库刷新都保留它已排队的勾选 %j', async extra => {
    const vault = new VaultManager()
    vault.setRoot(note.vaultRoot)
    const read = vi.fn(async () => task[0].raw + extra)
    const index = new class extends VaultIndex { protected readText = read }(vault)
    await index.update(note.path)
    listMarks.mockImplementation(query => index.listMarks(query?.path))
    const { load } = useMdMarkStore.getState()
    await load()
    const before = useMdMarkStore.getState().marks
    expect(patchMark(findMdMark('Work.md:1')!, { checked: true })).toBe(true)
    read.mockRejectedValueOnce(Error('EIO'))
    await index.update(note.path)
    await load(note)
    await load()
    expect(useMdMarkStore.getState().marks).toEqual(before)
    expect(useMdMarkStore.getState().overlay).toEqual({ 'Work.md:1': { checked: true } })
    await vi.advanceTimersByTimeAsync(401)
    expect(patch).toHaveBeenCalledExactlyOnceWith(note.path, task[0].raw, 0, '- [x] Work @2026-10-02')
    expect(warn).not.toHaveBeenCalled()
  })

  it('刷新后同一篇出现两条相同原文，撤销无法唯一定位的勾选', async () => {
    const { load } = useMdMarkStore.getState()
    listMarks.mockResolvedValueOnce(task).mockResolvedValueOnce(parseMdMarks([task[0].raw, task[0].raw].join('\n'), note.path, 'Work'))
    await load(note)
    expect(patchMark(task[0], { checked: true })).toBe(true)
    await load(note)
    await vi.advanceTimersByTimeAsync(401)
    expect(patch).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }))
  })

  it('两条待办交换行号后改期仍跟原任务，新勾选不带上别人的日期', async () => {
    const { load } = useMdMarkStore.getState()
    const lines = [task[0].raw, '- [ ] Plan @2026-10-03']
    const before = parseMdMarks(lines.join('\n'), note.path, 'Work')
    const after = parseMdMarks(lines.reverse().join('\n'), note.path, 'Work')
    listMarks.mockResolvedValueOnce(before).mockResolvedValueOnce(after).mockResolvedValue(after)
    await load(note)
    expect(patchMark(before[0], { due: '2026-10-04' })).toBe(true)
    await load(note)
    expect(useMdMarkStore.getState().overlay).toEqual({ [markKey(after[1])]: { due: '2026-10-04' } })
    expect(patchMark(after[0], { checked: true })).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(patch).toHaveBeenCalledTimes(2)
    expect(patch).toHaveBeenCalledWith(note.path, after[0].raw, 0, '- [x] Plan @2026-10-03')
    expect(patch).toHaveBeenCalledWith(note.path, after[1].raw, 0, '- [ ] Work @2026-10-04')
    expect(useMdMarkStore.getState().overlay).toEqual({})
  })

  it.each([
    ['换行', 'Plan @2026-10-02\nMeeting @2026-10-02', false],
    ['仅原文变化', '- Meeting @2026-10-02', false],
    ['原文不变', 'Meeting @2026-10-02', true],
  ] as const)('月视图按下日程后刷新，%s', async (_, text, allowed) => {
    const { MonthScroll } = await import('../../views/CalendarView')
    const { useMdCalDbs } = await import('./mdMarkStore')
    vi.setSystemTime(new Date(2026, 9, 2, 12))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    const root = createRoot(host)
    function Calendar() {
      const [db] = useMdCalDbs()
      const events = db.rows.map(row => ({
        db, row, key: row.rowId, raw: String(row.cells.date), title: row.name,
        start: new Date(2026, 9, 2), end: null, allDay: true, colId: 'date', color: '',
      }))
      return createElement(MonthScroll, {
        events, selectedKey: null, titleRef: { current: null }, canCreate: false,
        onDismiss: () => false, onDraft: vi.fn(), onCreate: vi.fn(), colorOf: () => '', onPick: vi.fn(),
      })
    }
    const refresh = async (body: string) => {
      listMarks.mockResolvedValueOnce(parseMdMarks(body, note.path, 'Work'))
      await act(async () => { await useMdMarkStore.getState().load() })
    }
    const point = vi.spyOn(document, 'elementFromPoint')
    try {
      await refresh('Meeting @2026-10-02')
      await act(async () => { root.render(createElement(Calendar)) })
      const button = host.querySelector<HTMLButtonElement>('[data-key="Work.md:1"]')!
      button.setPointerCapture = vi.fn()
      point.mockReturnValue(host.querySelector('.amx-cal-mcell[data-date="2026-10-03"]'))
      const dispatch = (type: string, clientX: number) => act(async () => {
        button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, button: 0 }))
      })
      await dispatch('pointerdown', 0)
      await refresh(text)
      expect(host.querySelector('[data-key="Work.md:1"]')).toBe(button)
      await dispatch('pointerup', 80)
      await act(async () => { await vi.advanceTimersByTimeAsync(401) })
      if (allowed) expect(patch).toHaveBeenCalledExactlyOnceWith(note.path, 'Meeting @2026-10-02', 0, 'Meeting @2026-10-03')
      else expect(patch).not.toHaveBeenCalled()
    } finally {
      point.mockRestore()
      await act(async () => { root.unmount() })
    }
  })

  it('提醒只检查当前库已就绪的投影，单篇读错后轮询仍会触发另一篇新增的提醒', async () => {
    const { installNotificationWiring } = await import('../../stores/notificationWiring')
    vi.setSystemTime(new Date(2026, 9, 2, 12))
    const marks = parseMdMarks('Work @remind:2026-10-02T11:30', note.path, 'Work')
    listMarks.mockResolvedValueOnce([])
    installNotificationWiring()
    await vi.advanceTimersByTimeAsync(0)
    useMdMarkStore.setState({ vaultRoot: 'Other', ready: true, marks })
    useMdMarkStore.setState({ vaultRoot: note.vaultRoot, ready: false, marks })
    expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'note.reminder' }))
    useMdMarkStore.setState({ ready: true })
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'note.reminder', text: 'Work' }))

    const vault = new VaultManager()
    vault.setRoot(note.vaultRoot)
    const read = vi.fn(async () => task[0].raw)
    const index = new class extends VaultIndex { protected readText = read }(vault)
    await index.update('A.md')
    listMarks.mockImplementation(query => index.listMarks(query?.path))
    await useMdMarkStore.getState().load()
    read.mockRejectedValueOnce(Error('EIO'))
    await index.update('A.md')
    read.mockResolvedValueOnce('Meeting @remind:2026-10-02T12:01')
    await index.update('B.md')
    warn.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'note.reminder', text: 'Meeting' }))
    expect(useMdMarkStore.getState().marks.map(m => m.path)).toEqual(['A.md', 'B.md'])
    expect(read).toHaveBeenCalledTimes(3)
  })
})

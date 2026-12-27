// @vitest-environment happy-dom
import type { EditorView } from '@milkdown/kit/prose/view'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import * as drafts from './draftStorage'
import { routeNote } from './router'

const disk = 'Draft\n'
const latest = 'Draft LASTEDIT\n'
const path = 'Work.md'
const vault = 'Notes'
const write = vi.fn()
const read = vi.fn<(path: string) => Promise<string>>()
const rename = vi.fn<(path: string, next: string) => Promise<string>>()
vi.mock('../api', () => ({ amadeus: {
  get writeTextFile() { return write },
  get readTextFile() { return read },
  get renamePageFile() { return rename },
  listPages: async () => [],
} }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const report = vi.fn()
const reload = vi.fn(async () => {})
let quit: () => Promise<void>
vi.stubGlobal('tangu', {
  reportOpenEditors: report,
  reloadWindow: reload,
  onQuitSave: (save: () => Promise<void>) => { quit = save; return () => {} },
})
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
afterAll(() => { vi.unstubAllGlobals() })

const pageStore = await import('../store/pageStore')
const { usePageStore } = pageStore
const { useMdMarkStore } = await import('../store/mdMarkStore')
const { UnifiedPage } = await import('./UnifiedPage')
const lifecycle = await import('./lifecycle')
const { registerQuitSave, saveOpenMdEditors } = await import('../../views/openMdEditors')
const { reloadWindow } = await import('../../reloadWindow')
let host: HTMLElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  report.mockClear()
  reload.mockClear()
  read.mockReset()
  rename.mockReset()
  write.mockReset().mockResolvedValue({ ok: true })
  usePageStore.setState({ vaultRoot: vault, activePage: null, activeNotePath: path })
  useMdMarkStore.setState({ load: vi.fn(async () => {}) })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await act(async () => { root.unmount() })
  host.remove()
  localStorage.clear()
  vi.useRealTimers()
})

async function mount(readOnly = false, raw = disk) {
  const route = routeNote(path, raw, true, '2026-01-01T00:00:00.000Z')
  if (route.editor !== 'unified') throw Error('Expected a unified note')
  read.mockResolvedValue(raw)
  const registered = vi.spyOn(lifecycle, 'registerUnifiedPipe')
  const probe = {} as { view(): EditorView; scheduleState(): { pending: boolean; lastSaved: string } }
  await act(async () => {
    root.render(createElement(UnifiedPage, { path, initial: route.initial, diskRaw: route.diskRaw, compact: true, readOnly, probe }))
  })
  const handle = registered.mock.calls.at(-1)![0]
  const pipe = handle.owner as { timer: unknown; chain: Promise<void>; retryTimer: unknown; retryN: number; failed: boolean; moveHandoff?: unknown }
  const flush = vi.spyOn(handle, 'flush')
  const view = probe.view()
  const original = view.state.doc
  const edit = () => act(async () => { view.dispatch(view.state.tr.insertText(' LASTEDIT', view.state.doc.content.size - 1)) })
  const undo = () => act(async () => { view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, original.content)) })
  const ask = async () => {
    const chain = pipe.chain
    const timer = pipe.timer
    const state = probe.scheduleState()
    const writes = write.mock.calls.length
    const all = vi.spyOn(lifecycle, 'flushUnifiedScopes')
    await quit()
    expect(all).not.toHaveBeenCalled()
    expect(flush).not.toHaveBeenCalled()
    expect(write).toHaveBeenCalledTimes(writes)
    expect(probe.scheduleState()).toEqual(state)
    expect(pipe.timer).toBe(timer)
    // writeNow 即使没发出文件写入，也会把任务排到串行链尾。
    expect(pipe.chain).toBe(chain)
  }
  return { probe, pipe, ask, edit, undo }
}

it.each([0, 300])('失焦后退出，输入后 %i ms 从当前文档同步存一次草稿，写盘次数为零', async delay => {
  const { probe, pipe, ask, edit } = await mount()
  await edit()
  if (delay) await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
  const before = probe.scheduleState()
  const timer = pipe.timer
  expect(before).toEqual({ lastSaved: disk, pending: delay > 0 })
  const stash = vi.spyOn(drafts, 'stashDraft')
  const clear = vi.spyOn(globalThis, 'clearTimeout')
  const ack = ask()
  expect(drafts.readDraft(vault, path)).toMatchObject({ text: latest, base: textFingerprint(disk) })
  await ack
  expect(stash).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledTimes(0)
  if (timer != null) expect(clear).not.toHaveBeenCalledWith(timer)
})

it.each([
  ['普通笔记', disk],
  ['打开时升级的笔记', ['---', 'amadeus_page: pg_work', 'amadeus_schema: amadeus.page/3', 'amadeus_layout: {"type":"stack","children":[]}', '---', '', '<!-- a 1 -->', '', 'Draft', ''].join('\n')],
  ['只有结构版本号的笔记', '---\namadeus_schema: amadeus.page/4\n---\n\nDraft\n'],
])('%s在首次编辑前就登记，未编辑退出不存草稿，第一击退出留下正文', async (_name, raw) => {
  const { ask, probe, edit } = await mount(false, raw)
  expect(report).toHaveBeenCalledExactlyOnceWith(1)
  const stash = vi.spyOn(drafts, 'stashDraft')
  await ask()
  expect(stash).not.toHaveBeenCalled()
  expect(drafts.readDraft(vault, path)).toBeNull()
  expect(probe.scheduleState()).toEqual({ pending: false, lastSaved: raw })
  await edit()
  await ask()
  expect(drafts.readDraft(vault, path)).toMatchObject({ text: latest, base: textFingerprint(raw) })
  expect(write).not.toHaveBeenCalled()
})

it.each([
  { raw: 'External\n', keep: true },
  { raw: latest, keep: false },
])('挂载补读晚于退出快照，按盘上是否已有该正文决定保留草稿 $keep', async ({ raw, keep }) => {
  let finish!: (value: string) => void
  read.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve }))
  const { edit, ask, probe } = await mount()
  expect(read).toHaveBeenCalledOnce()
  await edit()
  await ask()
  expect(probe.scheduleState().pending).toBe(false)
  const snapshot = drafts.readDraft(vault, path)
  expect(snapshot?.text).toBe(latest)
  await act(async () => { finish(raw) })
  expect(probe.scheduleState()).toEqual({ pending: false, lastSaved: raw })
  expect(drafts.readDraft(vault, path)).toEqual(keep ? snapshot : null)
  expect(write).not.toHaveBeenCalled()
})

it('标题改名尚未返回时不往原路径存，改名失败后还能正常存', async () => {
  let fail!: () => void
  rename.mockReturnValueOnce(new Promise<string>((_, reject) => { fail = () => reject(Error('Name taken')) }))
  vi.spyOn(pageStore, 'flushAllScopes').mockResolvedValue()
  const { edit, ask } = await mount()
  const title = host.querySelector<HTMLTextAreaElement>('.amx-title-input')!
  await act(async () => {
    title.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(title, 'Moved')
    title.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { title.blur() })
  expect(rename).toHaveBeenCalledExactlyOnceWith(path, 'Moved')
  await edit()
  const stash = vi.spyOn(drafts, 'stashDraft')
  await ask()
  expect(stash).not.toHaveBeenCalled()
  await act(async () => { fail() })
  await ask()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  expect(write).not.toHaveBeenCalled()
})

it('写失败后撤回，退出只清本实例的草稿，取消退出仍保留失败提示和重试计时', async () => {
  const { edit, undo, ask, pipe } = await mount()
  write.mockRejectedValueOnce(Error('Offline'))
  await edit()
  await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  const { retryTimer, retryN } = pipe
  expect(retryTimer).not.toBeNull()
  await undo()
  const clear = vi.spyOn(globalThis, 'clearTimeout')
  await act(async () => { await ask() })
  expect(drafts.readDraft(vault, path)).toBeNull()
  expect(pipe.failed).toBe(true)
  expect(pipe.retryN).toBe(retryN)
  expect(pipe.retryTimer).toBe(retryTimer)
  expect(clear).not.toHaveBeenCalledWith(retryTimer)
  expect(host.querySelector('[data-save="failed"]')).not.toBeNull()
  expect(write).toHaveBeenCalledTimes(1)
})

it('宿主重载不等笔记，也不随其他参与者额外存笔记草稿', async () => {
  const { edit, ask } = await mount()
  expect(saveOpenMdEditors()).toBeNull()
  reloadWindow()
  expect(reload).toHaveBeenCalledOnce()
  await edit()
  const save = vi.fn(async () => {})
  let active = true
  const changed = registerQuitSave({ unsaved: retry => active && !retry, save })
  try {
    await saveOpenMdEditors()
    expect(save).toHaveBeenCalledOnce()
    expect(drafts.readDraft(vault, path)).toBeNull()
    await ask()
    expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  } finally {
    active = false
    changed()
  }
})

it('正常保存收掉本实例的草稿，随后的退出不再留下草稿', async () => {
  const { edit, ask } = await mount()
  await edit()
  await ask()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
  expect(write).toHaveBeenCalledExactlyOnceWith(path, latest, { base: textFingerprint(disk) })
  expect(drafts.readDraft(vault, path)).toBeNull()
  await ask()
  expect(drafts.readDraft(vault, path)).toBeNull()
  expect(write).toHaveBeenCalledTimes(1)
})

it('取消退出后继续输入，下次退出能更新自己的草稿，撤回到盘上正文后清掉它', async () => {
  const { edit, undo, ask } = await mount()
  await edit()
  await ask()
  await edit()
  await ask()
  const raw = localStorage.getItem('amadeus.unsavedDraft:' + vault + ':' + path)
  expect(JSON.parse(raw!)).toEqual({ text: 'Draft LASTEDIT LASTEDIT\n', base: textFingerprint(disk), at: expect.any(Number) })
  await undo()
  await ask()
  expect(drafts.readDraft(vault, path)).toBeNull()
  expect(write).not.toHaveBeenCalled()
})

it.each(['occupied', 'unreadable', 'malformed'])('草稿格 %s 时不盖也不删', async state => {
  const { edit, ask } = await mount()
  await edit()
  const key = 'amadeus.unsavedDraft:' + vault + ':' + path
  drafts.stashDraft(vault, path, 'Other', disk)
  if (state === 'malformed') localStorage.setItem(key, '{')
  const original = localStorage.getItem(key)
  const get = vi.spyOn(localStorage, 'getItem')
  if (state === 'unreadable') get.mockImplementation(() => { throw Error('Read failed') })
  const set = vi.spyOn(localStorage, 'setItem')
  const remove = vi.spyOn(localStorage, 'removeItem')
  await ask()
  expect(get).toHaveBeenCalledWith(key)
  expect(set).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  get.mockRestore()
  expect(localStorage.getItem(key)).toBe(original)
  expect(write).not.toHaveBeenCalled()
})

it.each([
  { change: '基线', revert: false },
  { change: '基线', revert: true },
  { change: '时间', revert: false },
  { change: '时间', revert: true },
])('同正文但$change不同的草稿不盖不删，撤回为 $revert', async ({ change, revert }) => {
  const { edit, undo, ask } = await mount()
  await edit()
  await ask()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  if (change === '时间') vi.setSystemTime(Date.now() + 1)
  drafts.stashDraft(vault, path, latest, change === '基线' ? 'External\n' : disk)
  const theirs = drafts.readDraft(vault, path)
  await (revert ? undo() : edit())
  const set = vi.spyOn(localStorage, 'setItem')
  const remove = vi.spyOn(localStorage, 'removeItem')
  await ask()
  expect(set).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  expect(drafts.readDraft(vault, path)).toEqual(theirs)
  expect(write).not.toHaveBeenCalled()
})

it('存储失败后不认领其他实例随后写入的相同记录', async () => {
  const { edit, ask } = await mount()
  await edit()
  const set = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw Error('Quota') })
  await ask()
  expect(set).toHaveBeenCalledOnce()
  expect(drafts.readDraft(vault, path)).toBeNull()
  drafts.stashDraft(vault, path, latest, disk)
  await edit()
  set.mockClear()
  await ask()
  expect(set).not.toHaveBeenCalled()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
})

it.each(['held', 'moveHandoff', 'recovery', 'composing', 'viewComposing', 'retired'])('退出时跳过 %s', async state => {
  if (state === 'recovery') drafts.stashDraft(vault, path, 'Other', disk, 'closed')
  const { edit, pipe, probe, ask } = await mount()
  await edit()
  if (state === 'held') await lifecycle.holdUnifiedPath(path)
  if (state === 'moveHandoff') pipe.moveHandoff = { capture() {} }
  if (state === 'retired') {
    lifecycle.retireUnifiedPath(path, 'file', 'Moved.md')
    expect(report).toHaveBeenLastCalledWith(0)
    expect(saveOpenMdEditors()).toBeNull()
  }
  if (state === 'composing') document.dispatchEvent(new Event('compositionstart'))
  if (state === 'viewComposing') vi.spyOn(probe.view(), 'composing', 'get').mockReturnValue(true)
  if (state === 'recovery') expect(host.querySelector('[data-save="draft"]')).not.toBeNull()
  const stash = vi.spyOn(drafts, 'stashDraft')
  try {
    await ask()
    expect(stash).not.toHaveBeenCalled()
    expect(drafts.readDraft(vault, path)).toBeNull()
    if (state === 'recovery') expect(drafts.readDraft(vault, path, 'closed')?.text).toBe('Other')
    expect(write).not.toHaveBeenCalled()
  } finally {
    if (state === 'composing') document.dispatchEvent(new Event('compositionend'))
  }
})

it('只读实例不登记，可编辑实例卸载后不再参与', async () => {
  await mount(true)
  expect(report).not.toHaveBeenCalled()
  expect(saveOpenMdEditors()).toBeNull()
  await act(async () => { root.render(null) })
  await mount()
  await act(async () => { root.render(null) })
  expect(report.mock.calls).toEqual([[1], [0]])
  expect(saveOpenMdEditors()).toBeNull()
})

it('同窗一个实例抛错，另一个仍存一次并回执，其他参与者的重试不再存笔记', async () => {
  const fail = vi.fn(() => { throw Error('Cannot serialize') })
  const flush = vi.fn(async () => {})
  const off = lifecycle.registerUnifiedPipe({ path: 'Notes.md', flush, retire() {}, stashOnQuit: fail })
  let busy = true
  const save = vi.fn(async () => {})
  const changed = registerQuitSave({ unsaved: () => busy, save })
  try {
    const { edit } = await mount()
    await edit()
    const stash = vi.spyOn(drafts, 'stashDraft')
    await expect(quit()).resolves.toBeUndefined()
    expect(fail).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(3)
    expect(stash).toHaveBeenCalledTimes(1)
    expect(drafts.readDraft(vault, path)?.text).toBe(latest)
    expect(flush).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  } finally {
    busy = false
    changed()
    off()
  }
})

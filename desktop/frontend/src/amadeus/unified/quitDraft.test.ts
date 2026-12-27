// @vitest-environment happy-dom
import type { EditorView } from '@milkdown/kit/prose/view'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import * as drafts from './draftStorage'

const disk = 'Draft\n'
const latest = 'Draft LASTEDIT\n'
const path = 'Work.md'
const vault = 'Notes'
const write = vi.fn()
vi.mock('../api', () => ({ amadeus: {
  get writeTextFile() { return write },
  readTextFile: async () => disk,
  listPages: async () => [],
} }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const report = vi.fn()
let quit: () => Promise<void>
vi.stubGlobal('tangu', {
  reportOpenEditors: report,
  onQuitSave: (save: () => Promise<void>) => { quit = save; return () => {} },
})
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
afterAll(() => { vi.unstubAllGlobals() })

const { usePageStore } = await import('../store/pageStore')
const { useMdMarkStore } = await import('../store/mdMarkStore')
const { UnifiedPage } = await import('./UnifiedPage')
const lifecycle = await import('./lifecycle')
const { registerQuitSave, saveOpenMdEditors } = await import('../../views/openMdEditors')
let host: HTMLElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  report.mockClear()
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

async function mount(readOnly = false) {
  const registered = vi.spyOn(lifecycle, 'registerUnifiedPipe')
  const probe = {} as { view(): EditorView; scheduleState(): { pending: boolean; lastSaved: string } }
  await act(async () => {
    root.render(createElement(UnifiedPage, { path, initial: disk, compact: true, readOnly, probe }))
  })
  const handle = registered.mock.calls.at(-1)![0]
  const pipe = handle.owner as { timer: unknown; moveHandoff?: unknown }
  const flush = vi.spyOn(handle, 'flush')
  const view = probe.view()
  const edit = () => act(async () => { view.dispatch(view.state.tr.insertText(' LASTEDIT', view.state.doc.content.size - 1)) })
  return { probe, pipe, flush, edit }
}

it.each([0, 300])('失焦后退出，输入后 %i ms 从当前文档同步存一次草稿，写盘次数为零', async delay => {
  const { probe, pipe, flush, edit } = await mount()
  await edit()
  if (delay) await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
  const before = probe.scheduleState()
  const timer = pipe.timer
  expect(before).toEqual({ lastSaved: disk, pending: delay > 0 })
  const stash = vi.spyOn(drafts, 'stashDraft')
  const clear = vi.spyOn(globalThis, 'clearTimeout')
  const ack = quit()
  expect(drafts.readDraft(vault, path)).toMatchObject({ text: latest, base: textFingerprint(disk) })
  await ack
  expect(stash).toHaveBeenCalledTimes(1)
  expect(flush).toHaveBeenCalledTimes(0)
  expect(write).toHaveBeenCalledTimes(0)
  expect(probe.scheduleState()).toEqual(before)
  expect(pipe.timer).toBe(timer)
  if (timer != null) expect(clear).not.toHaveBeenCalledWith(timer)
})

it('只打开过的笔记也提前登记，退出时不存草稿，不写文件', async () => {
  await mount()
  expect(report).toHaveBeenCalledExactlyOnceWith(1)
  const stash = vi.spyOn(drafts, 'stashDraft')
  await quit()
  expect(stash).not.toHaveBeenCalled()
  expect(drafts.readDraft(vault, path)).toBeNull()
  expect(write).not.toHaveBeenCalled()
})

it('正常保存收掉本实例的草稿，随后的退出不再留下草稿', async () => {
  const { edit } = await mount()
  await edit()
  await quit()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
  expect(write).toHaveBeenCalledExactlyOnceWith(path, latest, { base: textFingerprint(disk) })
  expect(drafts.readDraft(vault, path)).toBeNull()
  await quit()
  expect(drafts.readDraft(vault, path)).toBeNull()
  expect(write).toHaveBeenCalledTimes(1)
})

it.each(['occupied', 'unreadable', 'malformed'])('草稿格 %s 时不盖也不删', async state => {
  const { edit } = await mount()
  await edit()
  const key = 'amadeus.unsavedDraft:' + vault + ':' + path
  drafts.stashDraft(vault, path, 'Other', disk)
  if (state === 'malformed') localStorage.setItem(key, '{')
  const original = localStorage.getItem(key)
  const get = vi.spyOn(localStorage, 'getItem')
  if (state === 'unreadable') get.mockImplementation(() => { throw Error('Read failed') })
  const set = vi.spyOn(localStorage, 'setItem')
  const remove = vi.spyOn(localStorage, 'removeItem')
  await quit()
  expect(get).toHaveBeenCalledWith(key)
  expect(set).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  get.mockRestore()
  expect(localStorage.getItem(key)).toBe(original)
  expect(write).not.toHaveBeenCalled()
})

it.each(['held', 'moveHandoff', 'recovery', 'composing', 'viewComposing', 'retired'])('退出时跳过 %s', async state => {
  if (state === 'recovery') drafts.stashDraft(vault, path, 'Other', disk, 'closed')
  const { edit, pipe, probe } = await mount()
  await edit()
  if (state === 'held') await lifecycle.holdUnifiedPath(path)
  if (state === 'moveHandoff') pipe.moveHandoff = { capture() {} }
  if (state === 'retired') lifecycle.retireUnifiedPath(path, 'file', 'Moved.md')
  if (state === 'composing') document.dispatchEvent(new Event('compositionstart'))
  if (state === 'viewComposing') vi.spyOn(probe.view(), 'composing', 'get').mockReturnValue(true)
  if (state === 'recovery') expect(host.querySelector('[data-save="draft"]')).not.toBeNull()
  const stash = vi.spyOn(drafts, 'stashDraft')
  try {
    await quit()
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

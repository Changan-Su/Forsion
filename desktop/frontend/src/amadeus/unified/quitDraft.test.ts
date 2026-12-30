// @vitest-environment happy-dom
import type { EditorView } from '@milkdown/kit/prose/view'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import * as drafts from './draftStorage'
import { routeNote } from './router'
import { TYPING_DRAFT_MS } from './typingDraft'

const disk = 'Draft\n'
const latest = 'Draft LASTEDIT\n'
const path = 'Work.md'
const vault = 'Notes'
const key = 'amadeus.unsavedDraft:' + vault + ':' + path
const write = vi.fn()
const read = vi.fn<(path: string) => Promise<string | null>>()
const rename = vi.fn<(path: string, next: string) => Promise<string>>()
vi.mock('../api', () => ({ amadeus: {
  get writeTextFile() { return write },
  get readTextFile() { return read },
  get renamePageFile() { return rename },
  listPages: async () => [],
} }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const report = vi.fn()
const canClaimDraftWindow = vi.fn<(owner: { kind: string; id?: string; at?: number }) => boolean>()
const reload = vi.fn(async () => {})
let quit: () => Promise<void>
let noteMoved: ((event: { root: string; from: string; to: string }) => void) | undefined
vi.stubGlobal('tangu', {
  canClaimDraftWindow,
  onNoteDraftMoved: (cb: typeof noteMoved) => { noteMoved = cb; return () => { noteMoved = undefined } },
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
const peers: Root[] = []
const checks: (() => () => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  report.mockClear()
  canClaimDraftWindow.mockReset().mockReturnValue(false)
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
  checks.length = 0
  await act(async () => {
    for (const peer of peers.splice(0)) peer.unmount()
    root.unmount()
  })
  host.remove()
  localStorage.clear()
  vi.useRealTimers()
})

async function ask() {
  const verify = checks.map(snapshot => snapshot())
  const writes = write.mock.calls.length
  const all = vi.spyOn(lifecycle, 'flushUnifiedScopes').mockClear()
  await quit()
  expect(all).not.toHaveBeenCalled()
  expect(write).toHaveBeenCalledTimes(writes)
  for (const check of verify) check()
}

async function mount(readOnly = false, raw = disk, scope?: string | null, note = path) {
  const route = routeNote(note, raw, true, '2026-01-01T00:00:00.000Z')
  if (route.editor !== 'unified') throw Error('Expected a unified note')
  read.mockResolvedValue(raw)
  const registered = vi.spyOn(lifecycle, 'registerUnifiedPipe')
  const probe = {} as { view(): EditorView; scheduleState(): { pending: boolean; lastSaved: string } }
  const target = scope === undefined ? root : createRoot(host.appendChild(document.createElement('div')))
  if (target !== root) peers.push(target)
  await act(async () => {
    const page = createElement(UnifiedPage, { path: note, initial: route.initial, diskRaw: route.diskRaw, compact: true, readOnly, probe })
    target.render(scope ? createElement(pageStore.PageScopeCtx.Provider, { value: scope }, page) : page)
  })
  const handle = registered.mock.calls.at(-1)![0]
  const pipe = handle.owner as { timer: unknown; chain: Promise<void>; retryTimer: unknown; retryN: number; failed: boolean; moveHandoff?: unknown }
  const flush = vi.spyOn(handle, 'flush')
  const view = probe.view()
  const original = view.state.doc
  const edit = (text = ' LASTEDIT') => act(async () => { view.dispatch(view.state.tr.insertText(text, view.state.doc.content.size - 1)) })
  const undo = () => act(async () => { view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, original.content)) })
  checks.push(() => {
    const chain = pipe.chain
    const enqueue = vi.spyOn(chain, 'then').mockClear()
    const timer = pipe.timer
    const state = probe.scheduleState()
    flush.mockClear()
    return () => {
      expect(flush).not.toHaveBeenCalled()
      expect(probe.scheduleState()).toEqual(state)
      expect(pipe.timer).toBe(timer)
      // writeNow 即使没发出文件写入，也会把任务排到串行链尾。
      expect(enqueue).not.toHaveBeenCalled()
      expect(pipe.chain).toBe(chain)
    }
  })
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
  expect(probe.view().state.doc.textContent).toBe(latest.trimEnd())
  expect(drafts.readDraft(vault, path)).toEqual(keep ? snapshot : null)
  expect(write).not.toHaveBeenCalled()
  if (keep) {
    await edit(' NEXT')
    await ask()
    const next = 'Draft LASTEDIT NEXT\n'
    expect(drafts.readDraft(vault, path)).toMatchObject({ text: next, base: textFingerprint(disk) })
    expect(write).not.toHaveBeenCalled()
    // 取消退出后，正常保存必须仍以原盘面为基线，拒写时先保全外部版本。
    write.mockResolvedValueOnce({ ok: false, current: raw })
    read.mockResolvedValueOnce(null)
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(write.mock.calls).toEqual([
      [path, next, { base: textFingerprint(disk) }],
      [expect.any(String), raw, { create: true }],
      [path, next, { base: textFingerprint(raw) }],
    ])
    expect(write.mock.calls[1][0]).not.toBe(path)
    expect(drafts.readDraft(vault, path)).toBeNull()
  } else {
    expect(probe.scheduleState()).toEqual({ pending: false, lastSaved: latest })
    await ask()
    expect(drafts.readDraft(vault, path)).toBeNull()
    expect(write).not.toHaveBeenCalled()
  }
})

async function startRename() {
  let fail!: () => void, finish!: () => void
  rename.mockReturnValueOnce(new Promise<string>((resolve, reject) => {
    fail = () => reject(Error('Name taken'))
    finish = () => resolve('Moved.md')
  }))
  vi.spyOn(pageStore, 'flushAllScopes').mockResolvedValue()
  const title = host.querySelector<HTMLTextAreaElement>('.amx-title-input')!
  await act(async () => {
    title.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(title, 'Moved')
    title.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { title.blur() })
  expect(rename).toHaveBeenCalledExactlyOnceWith(path, 'Moved')
  return { fail, finish }
}

it('标题改名尚未返回时不往原路径存，改名失败后还能正常存', async () => {
  const { edit, ask } = await mount()
  const { fail } = await startRename()
  await edit()
  const stash = vi.spyOn(drafts, 'stashDraft')
  await ask()
  expect(stash).not.toHaveBeenCalled()
  await act(async () => { fail() })
  await ask()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  expect(write).not.toHaveBeenCalled()
})

it.each([false, true])('同篇标题改名期间所有标签都跳过旧路径，失败后恢复处理，撤回为 %s', async revert => {
  const first = await mount()
  const second = await mount(false, disk, 'second')
  const other = await mount(false, disk, 'other', 'Other.md')
  if (revert) {
    await second.edit()
    await ask()
    expect(drafts.readDraft(vault, path, 'second')?.text).toBe(latest)
  }
  const { fail } = await startRename()
  await first.edit()
  await (revert ? second.undo() : second.edit())
  await other.edit()
  const stash = vi.spyOn(drafts, 'stashDraft')
  const clear = vi.spyOn(drafts, 'clearDraft')
  await ask()
  expect(stash.mock.calls.map(c => c[1])).toEqual(['Other.md'])
  expect(clear).not.toHaveBeenCalled()
  expect(drafts.readDraft(vault, path, 'second')?.text).toBe(revert ? latest : undefined)
  await act(async () => { fail() })
  await ask()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  expect(drafts.readDraft(vault, path, 'second')?.text).toBe(revert ? undefined : latest)
  expect(write).not.toHaveBeenCalled()
})

it('改名已返回但新路径补写尚未完成，其他标签仍不能向旧路径存稿', async () => {
  const first = await mount()
  const second = await mount(false, disk, 'second')
  const { finish } = await startRename()
  await first.edit()
  await second.edit()
  let written!: () => void
  write.mockReturnValueOnce(new Promise<void>(resolve => { written = resolve }))
  await act(async () => { finish() })
  expect(write).toHaveBeenCalledExactlyOnceWith('Moved.md', latest, { base: textFingerprint(disk) })
  const stash = vi.spyOn(drafts, 'stashDraft')
  try {
    await ask()
    expect(stash).not.toHaveBeenCalled()
  } finally {
    await act(async () => { written() })
  }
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
  const raw = localStorage.getItem(key)
  expect(JSON.parse(raw!)).toEqual({ text: 'Draft LASTEDIT LASTEDIT\n', base: textFingerprint(disk), at: expect.any(Number) })
  await undo()
  await ask()
  expect(drafts.readDraft(vault, path)).toBeNull()
  expect(write).not.toHaveBeenCalled()
})

it.each(['occupied', 'unreadable', 'malformed'])('草稿格 %s 时不盖也不删', async state => {
  const { edit, ask } = await mount()
  await edit()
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

it.each([
  { change: '基线', tick: false },
  { change: '时间', tick: false },
  { change: '基线', tick: true },
  { change: '时间', tick: true },
])('取消退出后另一实例替换了同文草稿的$change，定时存稿 $tick 和正常保存都保留原字节', async ({ change, tick }) => {
  const { edit } = await mount()
  await edit()
  await ask()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  if (change === '时间') vi.setSystemTime(Date.now() + 1)
  drafts.stashDraft(vault, path, latest, change === '基线' ? 'External\n' : disk)
  const theirs = localStorage.getItem(key)
  const get = vi.spyOn(localStorage, 'getItem')
  const set = vi.spyOn(localStorage, 'setItem')
  const remove = vi.spyOn(localStorage, 'removeItem')
  await edit(' NEXT')
  if (tick) {
    vi.mocked(document.hasFocus).mockReturnValue(true)
    // 连续输入使草稿节拍早于正常保存到达。
    for (let elapsed = 0; elapsed < TYPING_DRAFT_MS; elapsed += 100) {
      await edit('x')
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    }
    expect(get).toHaveBeenCalledWith(key)
    expect(write).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBe(theirs)
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
  const text = 'Draft LASTEDIT NEXT' + (tick ? 'x'.repeat(TYPING_DRAFT_MS / 100) : '') + '\n'
  expect(write).toHaveBeenCalledExactlyOnceWith(path, text, { base: textFingerprint(disk) })
  expect(set.mock.calls.filter(([k]) => k === key)).toHaveLength(0)
  expect(remove).not.toHaveBeenCalledWith(key)
  expect(localStorage.getItem(key)).toBe(theirs)
})

// 自动保存前也可能读取笔记视图。只有操作这份草稿时才触发一次故障。
function failDraftOnce(method: 'getItem' | 'removeItem') {
  const original = localStorage[method].bind(localStorage)
  let pending = true
  return vi.spyOn(localStorage, method).mockImplementation(name => {
    if (name !== key || !pending) return original(name)
    pending = false
    throw Error('Storage unavailable')
  })
}

it.each([
  { method: 'getItem', replace: false },
  { method: 'removeItem', replace: false },
  { method: 'getItem', replace: true },
  { method: 'removeItem', replace: true },
] as const)('撤回清稿时 $method 失败，下次退出重新核对归属，期间换稿为 $replace', async ({ method, replace }) => {
  const { edit, undo } = await mount()
  await edit()
  await ask()
  const saved = localStorage.getItem(key)
  expect(saved).not.toBeNull()
  await undo()
  const failed = failDraftOnce(method)
  await ask()
  expect(failed).toHaveBeenCalledWith(key)
  failed.mockRestore()
  expect(localStorage.getItem(key)).toBe(saved)
  if (replace) drafts.stashDraft(vault, path, latest, 'External\n')
  const previous = localStorage.getItem(key)
  await edit(' NEXT')
  await ask()
  if (replace) expect(localStorage.getItem(key)).toBe(previous)
  else expect(drafts.readDraft(vault, path)?.text).toBe('Draft NEXT\n')
  expect(write).not.toHaveBeenCalled()
})

it.each(['getItem', 'removeItem'] as const)('正常保存后清稿遇到 %s 失败，继续编辑仍可更新本实例草稿', async method => {
  const { edit } = await mount()
  await edit()
  await ask()
  const saved = localStorage.getItem(key)
  expect(saved).not.toBeNull()
  const failed = failDraftOnce(method)
  await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
  expect(failed).toHaveBeenCalledWith(key)
  failed.mockRestore()
  expect(write).toHaveBeenCalledExactlyOnceWith(path, latest, { base: textFingerprint(disk) })
  expect(localStorage.getItem(key)).toBe(saved)
  await edit(' NEXT')
  await ask()
  expect(drafts.readDraft(vault, path)).toMatchObject({ text: 'Draft LASTEDIT NEXT\n', base: textFingerprint(latest) })
})

it('两个独立窗口即使标签号相同，也各保留自己的退出草稿', async () => {
  const previous = location.href
  try {
    history.replaceState(null, '', '?window=detached&id=one')
    const first = await mount(false, disk, 'same-leaf')
    history.replaceState(null, '', '?window=detached&id=two')
    const second = await mount(false, disk, 'same-leaf')
    await first.edit()
    await second.edit(' OTHER')
    const set = vi.spyOn(localStorage, 'setItem')
    await ask()
    const entries = set.mock.calls.filter(([k]) => k.startsWith(key + '\0'))
    expect(new Set(entries.map(([k]) => k)).size).toBe(2)
    expect(entries.map(([k]) => JSON.parse(localStorage.getItem(k)!).text).sort()).toEqual([latest, 'Draft OTHER\n'])
    expect(write).not.toHaveBeenCalled()
  } finally { history.replaceState(null, '', previous) }
})

it.each(['detached', 'mini', 'floating'])('旧版 %s 的同标签草稿只在主进程确认早于本次启动后提示', async kind => {
  const previous = location.href
  try {
    history.replaceState(null, '', '?window=' + kind + '&id=one')
    const prior = drafts.stashDraft(vault, path, latest, disk, 'leaf')
    canClaimDraftWindow.mockReturnValue(false)
    await mount(false, disk, 'leaf')
    expect(host.querySelector('[data-save="draft"]')).toBeNull()
    canClaimDraftWindow.mockImplementation(owner => owner.kind === 'legacy' && owner.at === prior!.at)
    history.replaceState(null, '', '?window=' + kind + '&id=two')
    await mount(false, disk, 'other')
    expect(host.querySelector('[data-save="draft"]')).toBeNull()
    await mount(false, disk, 'leaf')
    expect(host.querySelector('[data-save="draft"]')).not.toBeNull()
    expect(drafts.readDraft(vault, path, 'leaf')).toMatchObject(prior!)
    expect(write).not.toHaveBeenCalled()
  } finally { history.replaceState(null, '', previous) }
})

it.each([false, true])('跨窗实际改名已经完成，引用尚在更新时把最后输入存到新路径，已有草稿 %s', async existing => {
  const { edit, ask } = await mount(false, disk, 'leaf')
  await edit()
  if (existing) await ask()
  noteMoved!({ root: 'Other', from: path, to: 'other.md' })
  noteMoved!({ root: vault, from: 'Unrelated.md', to: 'another.md' })
  noteMoved!({ root: vault, from: path, to: 'next.md' })
  await edit(' AFTER')
  await ask()
  expect(drafts.readDraft(vault, path, 'leaf')).toBeNull()
  expect(drafts.readDraft(vault, 'next.md', 'leaf')).toMatchObject({ text: 'Draft LASTEDIT AFTER\n', base: textFingerprint(disk) })
  noteMoved!({ root: vault, from: 'next.md', to: 'final.md' })
  await edit(' LATER')
  await ask()
  expect(drafts.readDraft(vault, 'next.md', 'leaf')).toBeNull()
  expect(drafts.readDraft(vault, 'final.md', 'leaf')?.text).toBe('Draft LASTEDIT AFTER LATER\n')
  expect(write).not.toHaveBeenCalled()
})

it('跨窗改名目标已有未确认的草稿时不覆盖，源稿也保留', async () => {
  const { edit, ask } = await mount()
  await edit()
  await ask()
  drafts.stashDraft(vault, 'next.md', 'other', disk)
  noteMoved!({ root: vault, from: path, to: 'next.md' })
  await edit(' AFTER')
  await ask()
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
  expect(drafts.readDraft(vault, 'next.md')?.text).toBe('other')
  expect(write).not.toHaveBeenCalled()
})

const owner = 'detached\0one\0same-leaf'

it('主窗只提示已关闭窗口的草稿，来源窗口重新打开后不能恢复或丢弃', async () => {
  drafts.stashDraft(vault, path, latest, disk, owner)
  const saved = drafts.readDraft(vault, path, owner)
  await mount()
  expect(canClaimDraftWindow).toHaveBeenCalledWith({ kind: 'detached', id: 'one' })
  expect(host.querySelector('[data-save="draft"]')).toBeNull()
  canClaimDraftWindow.mockReturnValue(true)
  await mount(false, disk, 'other-leaf')
  const banner = host.querySelector<HTMLElement>('[data-save="draft"]')!
  expect(banner).not.toBeNull()
  canClaimDraftWindow.mockReturnValue(false)
  await act(async () => { banner.querySelector<HTMLButtonElement>('.primary')!.click() })
  await act(async () => { banner.querySelector<HTMLButtonElement>('button:not(.primary)')!.click() })
  expect(drafts.readDraft(vault, path, owner)).toEqual(saved)
  expect(drafts.readDraft(vault, path, 'other-leaf')).toBeNull()
  expect(write).not.toHaveBeenCalled()
})

it('主进程未确认时独立窗草稿仍归原窗口，独立窗不能认领主窗草稿', async () => {
  canClaimDraftWindow.mockImplementation(() => { throw Error('No window registry') })
  expect(drafts.draftSlotLive(owner, () => false)).toBe(true)
  const previous = location.href
  try {
    history.replaceState(null, '', '?window=detached&id=one')
    expect(drafts.draftSlotLive(null, () => false)).toBe(true)
    expect(drafts.draftSlotLive('same-leaf', () => false)).toBe(true)
    expect(drafts.draftSlotLive(owner, leaf => leaf === 'same-leaf')).toBe(true)
    expect(drafts.draftSlotLive(owner, () => false)).toBe(false)
    drafts.stashDraft(vault, path, latest, disk, owner)
    await mount(false, disk, 'same-leaf')
    expect(host.querySelector('[data-save="draft"]')).not.toBeNull()
  } finally { history.replaceState(null, '', previous) }
})

it.each(['quota', 'unreadable', 'occupied', 'replaced'])('恢复草稿时 %s 不丢原件、不覆盖目标、不落盘', async state => {
  canClaimDraftWindow.mockReturnValue(true)
  drafts.stashDraft(vault, path, latest, disk, owner)
  await mount()
  const banner = host.querySelector<HTMLElement>('[data-save="draft"]')!
  if (state === 'occupied') drafts.stashDraft(vault, path, 'Different', disk)
  if (state === 'replaced') drafts.stashDraft(vault, path, latest, 'Changed', owner)
  const source = drafts.readDraft(vault, path, owner)
  const target = drafts.readDraft(vault, path)
  if (state === 'quota') vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw Error('Quota') })
  if (state === 'unreadable') vi.spyOn(localStorage, 'getItem').mockImplementationOnce(() => { throw Error('Read') })
  await act(async () => { banner.querySelector<HTMLButtonElement>('.primary')!.click() })
  expect(host.contains(banner)).toBe(true)
  expect(drafts.readDraft(vault, path, owner)).toEqual(source)
  expect(drafts.readDraft(vault, path)).toEqual(target)
  expect(write).not.toHaveBeenCalled()
})

it('另一页占用同名槽时，失焦保存两份独立正文，写入成功仅清自己的副本', async () => {
  const { edit } = await mount()
  await edit()
  drafts.stashDraft(vault, path, 'Other', disk)
  const original = localStorage.getItem(key)
  let done!: () => void
  write.mockImplementationOnce(() => new Promise<void>(resolve => { done = resolve }))
  await act(async () => { window.dispatchEvent(new Event('blur')) })
  try {
    const secondary = Object.keys(localStorage).filter(k => k.startsWith(key + '\0'))
    expect(secondary).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(secondary[0])!).text).toBe(latest)
    expect(localStorage.getItem(key)).toBe(original)
    expect(lifecycle.unifiedScopeLive(path, secondary[0].slice(key.length + 1))).toBe(true)
  } finally {
    await act(async () => { done() })
  }
  expect(localStorage.getItem(key)).toBe(original)
  expect(Object.keys(localStorage).filter(k => k.startsWith(key + '\0'))).toHaveLength(0)
})

it('两页都退出后，先处理主槽，再重开仍能恢复碰撞时另存的全文与原始基线', () => {
  const first = drafts.stashDraft(vault, path, 'Other', disk)!
  const second = drafts.stashDraft(vault, path, latest, disk, null, null, 'keep-both')!
  expect(second.slot).toBeTruthy()
  expect(drafts.readDraft(vault, path, null, () => false)).toMatchObject(first)
  expect(drafts.clearDraft(vault, path, first, null)).toBe(true)
  const found = drafts.readDraft(vault, path, null, () => false)!
  expect(found).toMatchObject({ text: latest, base: textFingerprint(disk), slot: second.slot })
  expect(drafts.claimDraft(vault, path, found, null)).toMatchObject({ text: latest, base: found.base, at: found.at })
  expect(drafts.peekDraftText(vault, path, second.slot)).toBeNull()
  expect(drafts.peekDraftText(vault, path, null)).toBe(latest)
})

it.each(['malformed', 'unreadable', 'quota'])('失焦存稿遇到 %s，不改原槽也不认领一份并未写好的副本', state => {
  drafts.stashDraft(vault, path, 'Other', disk)
  if (state === 'malformed') localStorage.setItem(key, '{')
  const before = localStorage.getItem(key)
  if (state === 'unreadable') vi.spyOn(localStorage, 'getItem').mockImplementationOnce(() => { throw Error('Read failed') })
  const set = vi.spyOn(localStorage, 'setItem')
  if (state === 'quota') set.mockImplementationOnce(() => { throw Error('Full') })
  expect(drafts.stashDraft(vault, path, latest, disk, null, null, 'keep-both')).toBeNull()
  expect(localStorage.getItem(key)).toBe(before)
  expect(set).toHaveBeenCalledTimes(state === 'quota' ? 1 : 0)
})

it('失焦和丢弃提示都不能覆盖后来写入的同文不同基线草稿', async () => {
  drafts.stashDraft(vault, path, latest, disk)
  const { edit } = await mount()
  const discard = host.querySelector<HTMLButtonElement>('[data-save="draft"] button:not(.primary)')!
  await edit(' EDIT')
  drafts.stashDraft(vault, path, latest, 'External')
  const replacement = localStorage.getItem(key)
  await act(async () => { window.dispatchEvent(new Event('blur')) })
  expect(localStorage.getItem(key)).toBe(replacement)
  await act(async () => { discard.click() })
  expect(localStorage.getItem(key)).toBe(replacement)
})

it('Windows 旧路径迁移占满空间后保留原件，重试成功后保留草稿原有的冲突基线', () => {
  const root = 'C:\\Notes'
  const old = 'Folder\\Work.md'
  const next = 'Folder/Work.md'
  const saved = drafts.stashDraft(root, old, latest, 'Original', 'old-leaf')!
  const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('Quota') })
  const found = drafts.readDraft(root, next, 'new-leaf', () => false)!
  expect(drafts.claimDraft(root, next, found, 'new-leaf')).toBeNull()
  expect(drafts.readDraft(root, old, 'old-leaf')).toMatchObject(saved)
  set.mockRestore()
  const claimed = drafts.claimDraft(root, next, found, 'new-leaf')
  expect(claimed).toEqual({ ...saved, slot: 'new-leaf' })
  expect(drafts.readDraft(root, next, 'new-leaf')).toEqual(claimed)
  expect(drafts.readDraft(root, old, 'old-leaf')).toBeNull()
})

it('同窗两个实例顺序访问同一空格，第二个读到首份草稿后跳过并回执', async () => {
  const first = await mount()
  const second = await mount(false, disk, null)
  await first.edit()
  await second.edit(' OTHER')
  const set = vi.spyOn(localStorage, 'setItem')
  await ask()
  expect(set.mock.calls.filter(([k]) => k === key)).toHaveLength(1)
  expect(drafts.readDraft(vault, path)?.text).toBe(latest)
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
    await expect(ask()).resolves.toBeUndefined()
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

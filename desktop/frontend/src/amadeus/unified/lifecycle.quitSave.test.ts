// @vitest-environment happy-dom
import { undo } from '@milkdown/kit/prose/history'
import type { EditorView } from '@milkdown/kit/prose/view'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'

const { read, write, rename } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), rename: vi.fn() }))
vi.mock('../api', () => ({ amadeus: { readTextFile: read, writeTextFile: write, renamePageFile: rename, listPages: async () => [] } }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const report = vi.fn()
let quit: () => Promise<void>
const bridge = {
  reportOpenEditors: report,
  onQuitSave: (save: typeof quit) => { quit = save; return () => {} },
  reloadWindow: vi.fn(async () => {}),
}
vi.stubGlobal('tangu', bridge)
const { usePageStore } = await import('../store/pageStore')
const { useMdMarkStore } = await import('../store/mdMarkStore')
const { UnifiedPage } = await import('./UnifiedPage')
const { announceUnifiedWrite, holdUnifiedPath, registerUnifiedPipe, retireUnifiedPath, unifiedBody } = await import('./lifecycle')
const { saveOpenMdEditors } = await import('../../views/openMdEditors')
const { reloadWindow } = await import('../../reloadWindow')
const { routeNote } = await import('./router')
const { splitFm } = await import('./fm')
const { readDraft, stashDraft } = await import('./writeSafety')
const { __resetTypingGuard, isComposing } = await import('../store/typingGuard')

const path = 'Work.md'
const draftKey = 'amadeus.unsavedDraft:Notes:' + path
// 撤销后序列化的段落带换行，原文也带换行才能让撤销结果逐字等于在途写入的旧基线。
const disk = 'Draft\n'
const off: Array<() => void> = []
let host: HTMLElement
const roots = new Set<Root>()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('tangu', bridge)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  report.mockClear()
  bridge.reloadWindow.mockClear()
  read.mockReset().mockResolvedValue(disk)
  write.mockReset().mockResolvedValue({ ok: true })
  rename.mockReset()
  usePageStore.setState({ vaultRoot: 'Notes', onlineVault: null, activePage: null, activeNotePath: path })
  useMdMarkStore.setState({ load: vi.fn(async () => {}) })
  host = document.body.appendChild(document.createElement('div'))
})

afterEach(async () => {
  while (off.length) off.pop()!()
  await act(async () => { for (const root of roots) root.unmount() })
  roots.clear()
  host.remove()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function open({ name = path, readOnly = false, initial = disk, diskRaw = initial, compact = true } = {}) {
  const root = createRoot(host.appendChild(document.createElement('div')))
  roots.add(root)
  const probe = {} as { view(): EditorView; reconciled?: number; scheduleState(): { pending: boolean; lastSaved: string } }
  await act(async () => {
    root.render(createElement(UnifiedPage, { path: name, initial, diskRaw, compact, readOnly, probe }))
  })
  const view = probe.view()
  expect(view.state.doc.textBetween(0, view.state.doc.content.size, '\n\n')).toBe(splitFm(initial).body.trimEnd())
  return {
    probe,
    close: async () => {
      await act(async () => { root.unmount() })
      roots.delete(root)
    },
    type: (text: string) => {
      const end = view.state.doc.content.size - 1
      view.dispatch(view.state.tr.insertText(text, end))
    },
    undo: () => expect(undo(view.state, view.dispatch)).toBe(true),
  }
}

function pause() {
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  return { done, finish }
}

function holdWrite() {
  const gate = pause()
  write.mockReturnValueOnce(gate.done)
  return gate.finish
}

function blockDraftStorage(method: 'getItem' | 'setItem') {
  const storage = localStorage
  const fail = vi.fn(() => { throw new Error('Storage unavailable') })
  // happy-dom 已经把方法绑定到实例，替换原型方法不会影响已有的存储对象。
  vi.stubGlobal('localStorage', new Proxy(storage, {
    get(target, property) {
      if (property !== method) return Reflect.get(target, property)
      return (key: string, value: string) => {
        if (key === draftKey) return fail()
        return method === 'getItem' ? target.getItem(key) : target.setItem(key, value)
      }
    },
  }))
  return { fail, restore: () => vi.stubGlobal('localStorage', storage) }
}

it('reports an open writable note but never writes an untouched in-memory conversion', async () => {
  const raw = ['---', 'amadeus_page: pg_test', 'amadeus_schema: amadeus.page/3',
    'amadeus_layout: {"type":"stack","children":[]}', '---', '', '<!-- a 1 -->', '', 'Draft', ''].join('\n')
  const routed = routeNote(path, raw, true, '2026-01-01T00:00:00.000Z')
  if (routed.editor !== 'unified' || !routed.upgradedFromV3) throw new Error('Expected an in-memory upgrade')
  expect(routed.initial).toBe(disk)
  read.mockResolvedValue(raw)
  await open(routed)
  expect(report.mock.calls).toEqual([[1]])
  await act(async () => { await quit() })
  expect(write).not.toHaveBeenCalled()
})

it.each([0, 300])('saves the live document on quit after %i ms with the original disk fingerprint', async delay => {
  const page = await open()
  expect(report.mock.calls).toEqual([[1]])
  await act(async () => {
    page.type('LASTEDIT')
    if (delay) await vi.advanceTimersByTimeAsync(delay)
  })
  expect(unifiedBody(path)).toBe(delay ? 'DraftLASTEDIT\n' : disk)
  expect(write).not.toHaveBeenCalled()
  await act(async () => { await quit() })
  expect(write.mock.calls).toEqual([[path, 'DraftLASTEDIT\n', { base: textFingerprint(disk) }]])
})

it('skips an edit undone before the first write', async () => {
  const page = await open()
  expect(report.mock.calls).toEqual([[1]])
  await act(async () => {
    page.type('1')
    await vi.advanceTimersByTimeAsync(300)
    expect(unifiedBody(path)).toBe('Draft1\n')
    page.undo()
    await quit()
  })
  expect(unifiedBody(path)).toBe(disk)
  expect(write).not.toHaveBeenCalled()
})

it('commits only a changed property while its input still has focus and waits for the write', async () => {
  const initial = '---\nstatus: todo\ncount: 3\n---\nDraft\n'
  read.mockResolvedValue(initial)
  await open({ initial, compact: false })
  act(() => { host.querySelector<HTMLButtonElement>('.amx-props-chip')!.click() })
  const input = host.querySelector<HTMLInputElement>('.amx-prop-row .amx-prop-input')!
  act(() => { input.focus() })
  await act(async () => { await quit() })
  expect(write).not.toHaveBeenCalled()
  const finish = holdWrite()
  const ack = vi.fn()
  let saving!: Promise<void>
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'doing')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    expect(document.activeElement).toBe(input)
    saving = quit().then(ack)
  })
  expect(write.mock.calls).toEqual([[path, initial.replace('todo', 'doing'), { base: textFingerprint(initial) }]])
  expect(ack).not.toHaveBeenCalled()
  await act(async () => { finish(); await saving })
  expect(write).toHaveBeenCalledOnce()
  expect(ack).toHaveBeenCalledOnce()
})

it('does not reserialize an untouched note after a live external change with a standalone schema line', async () => {
  const initial = '---\namadeus_schema: amadeus.page/4\n---\nDraft\n'
  const external = initial.replace('Draft', 'Updated')
  read.mockResolvedValue(initial)
  const page = await open({ initial })
  read.mockResolvedValue(external)
  await act(async () => { announceUnifiedWrite(path, {}) })
  expect(page.probe.reconciled).toBe(1)
  expect(page.probe.view().state.doc.textContent).toBe('Updated')
  await act(async () => { await quit() })
  expect(write).not.toHaveBeenCalled()
  expect(page.probe.scheduleState()).toEqual({ pending: false, lastSaved: external })
})

it('writes once across two live editors of the same note and leaves the reconciled peer clean', async () => {
  const initial = '---\r\nstatus: todo\r\n---\r\nDraft\r\n'
  let bytes = initial
  read.mockImplementation(async () => bytes)
  write.mockImplementation(async (_path: string, text: string) => { bytes = text; return { ok: true } })
  const author = await open({ initial })
  const peer = await open({ initial })
  await act(async () => { author.type('1'); await quit() })
  expect(peer.probe.reconciled).toBe(1)
  expect(peer.probe.view().state.doc.textContent).toBe('Draft1')
  await act(async () => { await quit() })
  const expected = initial.replace('Draft', 'Draft1')
  expect(write.mock.calls).toEqual([[path, expected, { base: textFingerprint(initial) }]])
  expect(bytes).toBe(expected)
})

it('keeps a local edit when a pending read returns before a rejected quit write', async () => {
  const external = 'Updated\n'
  const local = 'Draft1\n'
  let returnRead!: (text: string) => void
  let rejectBase!: (result: { ok: false; current: string }) => void
  read.mockReturnValueOnce(new Promise<string>(resolve => { returnRead = resolve }))
    .mockImplementation(async (name: string) => name === path ? external : null)
  write.mockReturnValueOnce(new Promise<{ ok: false; current: string }>(resolve => { rejectBase = resolve }))
    .mockResolvedValueOnce({ ok: true })
  const finish = holdWrite()
  const page = await open()
  expect(read.mock.calls).toEqual([[path]])
  const ack = vi.fn()
  let saving!: Promise<void>
  await act(async () => { page.type('1'); saving = quit().then(ack) })
  expect(write.mock.calls).toEqual([[path, local, { base: textFingerprint(disk) }]])
  await act(async () => { returnRead(external) })
  expect(page.probe.view().state.doc.textContent).toBe('Draft1')
  await act(async () => { rejectBase({ ok: false, current: external }) })
  expect(write.mock.calls.slice(1)).toEqual([
    [expect.not.stringMatching(/^Work\.md$/), external, { create: true }],
    [path, local, { base: textFingerprint(external) }],
  ])
  expect(ack).not.toHaveBeenCalled()
  await act(async () => { finish(); await saving })
  expect(write).toHaveBeenCalledTimes(3)
  expect(page.probe.scheduleState()).toEqual({ pending: false, lastSaved: local })
  expect(ack).toHaveBeenCalledOnce()
})

it.each(['type', 'undo'])('checks the live document again after a pending quit write and a further %s', async action => {
  const page = await open()
  const finish = holdWrite()
  const ack = vi.fn()
  let saving!: Promise<void>
  await act(async () => {
    page.type('1')
    saving = quit().then(ack)
  })
  expect(write).toHaveBeenCalledTimes(1)
  expect(ack).not.toHaveBeenCalled()
  await act(async () => {
    if (action === 'undo') page.undo()
    else page.type('2')
    finish()
    await saving
  })
  expect(write.mock.calls).toEqual([
    [path, 'Draft1\n', { base: textFingerprint(disk) }],
    [path, action === 'undo' ? disk : 'Draft12\n', { base: textFingerprint('Draft1\n') }],
  ])
  expect(ack).toHaveBeenCalledOnce()
})

it.each(['type', 'undo'])('ignores a mount read older than the first quit write and a further %s', async action => {
  const mount = pause()
  const first = pause()
  const other = pause()
  let bytes = disk
  read.mockReturnValueOnce(mount.done.then(() => disk))
  write.mockImplementation(async (name: string, text: string) => {
    if (name !== path) return other.done
    if (text === 'Draft1\n') await first.done
    bytes = text
    return { ok: true }
  })
  const page = await open()
  const peer = await open({ name: 'Other.md' })
  expect(read.mock.calls).toEqual([[path], ['Other.md']])
  const ack = vi.fn()
  let saving!: Promise<void>
  await act(async () => { page.type('1'); peer.type('3'); saving = quit().then(ack) })
  expect(write).toHaveBeenCalledTimes(2)
  await act(async () => {
    if (action === 'undo') page.undo()
    else page.type('2')
    first.finish()
  })
  expect(bytes).toBe('Draft1\n')
  await act(async () => { mount.finish() })
  expect(ack).not.toHaveBeenCalled()
  const expected = action === 'undo' ? disk : 'Draft12\n'
  expect(page.probe.scheduleState().lastSaved).toBe('Draft1\n')
  expect(page.probe.view().state.doc.textContent).toBe(expected.trimEnd())
  await act(async () => { other.finish(); await saving })
  expect(write.mock.calls).toEqual([
    [path, 'Draft1\n', { base: textFingerprint(disk) }],
    ['Other.md', 'Draft3\n', { base: textFingerprint(disk) }],
    [path, expected, { base: textFingerprint('Draft1\n') }],
  ])
  expect(bytes).toBe(expected)
  expect(page.probe.view().state.doc.textContent).toBe(expected.trimEnd())
  expect(page.probe.scheduleState()).toEqual({ pending: false, lastSaved: expected })
  expect(ack).toHaveBeenCalledOnce()
})

it('waits for the conflict copy and note write instead of deferring a merge while composing on quit', async () => {
  const base = 'First\n\nMiddle\n\nLast\n'
  const local = base.replace('First', 'First edit')
  const external = base.replace('Last', 'Last edit')
  const files = new Map([[path, base]])
  const copy = pause()
  const final = pause()
  read.mockImplementation(async (name: string) => files.get(name) ?? null)
  write.mockImplementation(async (name: string, text: string, opts: { base?: string; create?: boolean }) => {
    const current = files.get(name)
    if (current != null && textFingerprint(current) !== opts.base) return { ok: false, current }
    await (opts.create ? copy : final).done
    files.set(name, text)
    return { ok: true }
  })
  const page = await open({ initial: base })
  const view = page.probe.view()
  await act(async () => {
    view.dispatch(view.state.tr.insertText(' edit', view.state.doc.firstChild!.nodeSize - 1))
    await vi.advanceTimersByTimeAsync(300)
  })
  expect(page.probe.scheduleState().pending).toBe(true)
  files.set(path, external)
  document.dispatchEvent(new Event('compositionstart'))
  const ack = vi.fn()
  let saving!: Promise<void>
  try {
    expect(isComposing()).toBe(true)
    await act(async () => { saving = quit().then(ack) })
    expect(ack).not.toHaveBeenCalled()
    expect(write.mock.calls).toEqual([
      [path, local, { base: textFingerprint(base) }],
      [expect.not.stringMatching(/^Work\.md$/), external, { create: true }],
    ])
    await act(async () => { copy.finish() })
    expect(files.get(write.mock.calls[1][0])).toBe(external)
    expect(files.get(path)).toBe(external)
    expect(write).toHaveBeenLastCalledWith(path, local, { base: textFingerprint(external) })
    expect(ack).not.toHaveBeenCalled()
    await act(async () => { final.finish(); await saving })
    expect(write).toHaveBeenCalledTimes(3)
    expect(files.get(path)).toBe(local)
    expect(ack).toHaveBeenCalledOnce()
  } finally {
    document.dispatchEvent(new Event('compositionend'))
    __resetTypingGuard()
  }
})

it('waits for an autosave even when an undo already matches its old disk baseline', async () => {
  const page = await open()
  const finish = holdWrite()
  await act(async () => {
    page.type('1')
    await vi.advanceTimersByTimeAsync(1100)
  })
  expect(write).toHaveBeenCalledTimes(1)
  const ack = vi.fn()
  let saving!: Promise<void>
  await act(async () => {
    page.undo()
    saving = quit().then(ack)
  })
  expect(ack).not.toHaveBeenCalled()
  await act(async () => { finish(); await saving })
  expect(write.mock.calls.map(([, text]) => text)).toEqual(['Draft1\n', disk])
  expect(ack).toHaveBeenCalledOnce()
})

it('keeps the initial fingerprint when the second read on mount fails', async () => {
  read.mockResolvedValue(null)
  const page = await open()
  expect(read).toHaveBeenCalledWith(path)
  await act(async () => { await quit() })
  expect(write).not.toHaveBeenCalled()
  await act(async () => { page.type('1'); await quit() })
  expect(write.mock.calls).toEqual([[path, 'Draft1\n', { base: textFingerprint(disk) }]])
})

it('keeps the draft and acknowledges quit when the host cannot read the file for comparison', async () => {
  write.mockRejectedValue(new Error('EACCES'))
  const page = await open()
  const ack = vi.fn()
  await act(async () => { page.type('1'); await quit().then(ack) })
  expect(write.mock.calls).toEqual(Array(3).fill([path, 'Draft1\n', { base: textFingerprint(disk) }]))
  expect(page.probe.scheduleState()).toEqual({ pending: true, lastSaved: disk })
  expect(readDraft('Notes', path)).toMatchObject({ text: 'Draft1\n', base: textFingerprint(disk) })
  expect(host.querySelector('[data-save="failed"]')).toBeTruthy()
  expect(ack).toHaveBeenCalledOnce()
})

it.each(['always fails', 'succeeds on retry'])('keeps the unclaimed recovery draft when the quit write %s', async result => {
  stashDraft('Notes', path, 'Earlier draft\n', disk)
  const original = localStorage.getItem(draftKey)
  const page = await open()
  expect(host.querySelector('[data-save="draft"]')).toBeTruthy()
  write.mockRejectedValueOnce(new Error('EACCES'))
  const failed = result === 'always fails'
  if (failed) write.mockRejectedValue(new Error('EACCES'))
  const ack = vi.fn()
  await act(async () => { page.type('1'); await quit().then(ack) })
  expect(ack).toHaveBeenCalledOnce()
  expect(write.mock.calls).toEqual(Array(failed ? 3 : 2).fill([path, 'Draft1\n', { base: textFingerprint(disk) }]))
  expect(page.probe.scheduleState().pending).toBe(failed)
  expect(localStorage.getItem(draftKey)).toBe(original)
  await page.close()
  expect(localStorage.getItem(draftKey)).toBe(original)
})

it.each(['read error', 'invalid JSON'])('does not overwrite or claim a draft it cannot read on quit (%s)', async issue => {
  stashDraft('Notes', path, 'Draft1\n', disk)
  if (issue === 'invalid JSON') localStorage.setItem(draftKey, '{')
  const original = localStorage.getItem(draftKey)
  const page = await open()
  const blocked = issue === 'read error' ? blockDraftStorage('getItem') : null
  write.mockRejectedValueOnce(new Error('Offline')).mockImplementationOnce(async () => {
    blocked?.restore()
    return { ok: true }
  })
  const ack = vi.fn()
  await act(async () => { page.type('1'); await quit().then(ack) })
  expect(ack).toHaveBeenCalledOnce()
  expect(write).toHaveBeenCalledTimes(2)
  expect(localStorage.getItem(draftKey)).toBe(original)
  if (blocked) expect(blocked.fail).toHaveBeenCalled()
})

it('preserves the pending recovery choice across blur, failed quit and unload', async () => {
  stashDraft('Notes', path, 'Earlier draft\n', disk)
  const original = localStorage.getItem(draftKey)
  const page = await open()
  write.mockRejectedValue(new Error('Offline'))
  await act(async () => {
    page.type('1')
    window.dispatchEvent(new Event('blur'))
    await quit()
    window.dispatchEvent(new Event('beforeunload'))
  })
  expect(write).toHaveBeenCalledWith(path, 'Draft1\n', { base: textFingerprint(disk) })
  expect(localStorage.getItem(draftKey)).toBe(original)
})

it('does not claim matching text placed in the slot after a failed draft write', async () => {
  const page = await open()
  const blocked = blockDraftStorage('setItem')
  write.mockRejectedValueOnce(new Error('Offline')).mockImplementationOnce(async () => {
    blocked.restore()
    stashDraft('Notes', path, 'Draft1\n', 'Other base\n')
    return { ok: true }
  })
  await act(async () => { page.type('1'); await quit() })
  expect(blocked.fail).toHaveBeenCalledOnce()
  expect(write).toHaveBeenCalledTimes(2)
  expect(readDraft('Notes', path)).toMatchObject({ text: 'Draft1\n', base: textFingerprint('Other base\n') })
})

it('leaves an unclaimed destination draft intact if the move write fails during quit', async () => {
  const next = 'Next.md'
  stashDraft('Notes', next, 'Earlier draft\n', disk)
  const key = 'amadeus.unsavedDraft:Notes:' + next
  const original = localStorage.getItem(key)
  const page = await open()
  const release = await holdUnifiedPath(path)
  write.mockRejectedValue(new Error('Offline'))
  const ack = vi.fn()
  await act(async () => {
    page.type('1')
    const saving = quit().then(ack)
    await release(next)
    await saving
  })
  expect(write.mock.calls).toEqual([[next, 'Draft1\n', { base: textFingerprint(disk) }]])
  expect(ack).toHaveBeenCalledOnce()
  expect(localStorage.getItem(key)).toBe(original)
})

it('discards only the failed edit after undo without writing or prompting for it on reopen', async () => {
  write.mockRejectedValueOnce(new Error('Offline'))
  const page = await open()
  await act(async () => { page.type('1'); await vi.advanceTimersByTimeAsync(1100) })
  expect(readDraft('Notes', path)?.text).toBe('Draft1\n')
  await act(async () => { page.undo(); await quit() })
  expect(readDraft('Notes', path)).toBeNull()
  expect(host.querySelector('[data-save="failed"]')).toBeNull()
  await page.close()
  await open()
  expect(host.querySelector('[data-save="draft"]')).toBeNull()
  expect(write.mock.calls).toEqual([[path, 'Draft1\n', { base: textFingerprint(disk) }]])
})

it.each(['moved', 'failed'])('waits for a title rename before writing on quit (%s)', async result => {
  const next = 'Next.md'
  const files = new Map([[path, disk]])
  const renamed = pause()
  const written = pause()
  const moved = result === 'moved'
  rename.mockImplementationOnce(async () => {
    if (moved) {
      files.set(next, files.get(path)!)
      files.delete(path)
      // 旧路径已属于另一篇笔记，内容指纹恰好相同。
      files.set(path, disk)
    }
    await renamed.done
    if (!moved) throw new Error('Name taken')
    return next
  })
  read.mockImplementation(async (name: string) => files.get(name) ?? null)
  write.mockImplementation(async (name: string, text: string) => {
    await written.done
    files.set(name, text)
    return { ok: true }
  })
  const page = await open()
  const title = host.querySelector<HTMLTextAreaElement>('textarea.amx-title-input')!
  act(() => {
    title.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(title, 'Next')
    title.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    title.blur()
    await vi.waitFor(() => expect(rename).toHaveBeenCalledOnce())
  })
  expect(rename).toHaveBeenCalledWith(path, 'Next')
  const ack = vi.fn()
  let saving!: Promise<void>
  await act(async () => { page.type('1'); saving = quit().then(ack) })
  const earlyWrites = write.mock.calls.length
  expect(ack).not.toHaveBeenCalled()
  await act(async () => { renamed.finish() })
  expect(ack).not.toHaveBeenCalled()
  await act(async () => { written.finish(); await saving })
  expect(earlyWrites).toBe(0)
  const target = moved ? next : path
  expect(write.mock.calls).toEqual([[target, 'Draft1\n', { base: textFingerprint(disk) }]])
  if (moved) expect(files.get(path)).toBe(disk)
  expect(files.get(target)).toBe('Draft1\n')
  expect(ack).toHaveBeenCalledOnce()
})

it.each(['Notes/Work.md', null])('waits for the move to release the edited note before replying (destination %s)', async destination => {
  const page = await open()
  const release = await holdUnifiedPath(path)
  const finish = holdWrite()
  const ack = vi.fn()
  let saving!: Promise<void>
  await act(async () => { page.type('1'); saving = quit().then(ack) })
  expect(ack).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  let moving!: Promise<void>
  await act(async () => { moving = release(destination) })
  expect(write.mock.calls).toEqual([[destination ?? path, 'Draft1\n', { base: textFingerprint(disk) }]])
  expect(ack).not.toHaveBeenCalled()
  await act(async () => { finish(); await moving; await saving })
  expect(write).toHaveBeenCalledOnce()
  expect(ack).toHaveBeenCalledOnce()
})

it('waits for the note write before asking the host to reload the window', async () => {
  const page = await open()
  const finish = holdWrite()
  await act(async () => { page.type('1'); reloadWindow() })
  expect(write.mock.calls).toEqual([[path, 'Draft1\n', { base: textFingerprint(disk) }]])
  expect(bridge.reloadWindow).not.toHaveBeenCalled()
  await act(async () => { finish() })
  expect(bridge.reloadWindow).toHaveBeenCalledOnce()
})

it('skips a clean peer and a failed read, and waits for other saves despite throws and rejections', async () => {
  const skip = vi.fn(async () => {})
  const add = (dirty: () => boolean, flush: () => Promise<void>) => {
    off.push(registerUnifiedPipe({ path, dirty, flush, retire: () => {} }))
  }
  add(() => false, skip)
  add(() => { throw new Error('Unavailable') }, skip)
  add(() => true, () => { throw new Error('Closed') })
  add(() => true, async () => { throw new Error('Offline') })
  let pending = true
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const flush = vi.fn(async () => { await gate; pending = false })
  add(() => pending, flush)
  expect(report.mock.calls).toEqual([[1]])
  const ack = vi.fn()
  const saving = quit().then(ack)
  await vi.advanceTimersByTimeAsync(0)
  expect(ack).not.toHaveBeenCalled()
  finish()
  await saving
  expect(skip).not.toHaveBeenCalled()
  expect(flush).toHaveBeenCalledOnce()
  expect(ack).toHaveBeenCalledOnce()
})

it('leaves read-only, retired and unmounted pages out of the window count', async () => {
  await open({ readOnly: true })
  expect(saveOpenMdEditors()).toBeNull()
  expect(report).not.toHaveBeenCalled()
  const retired = await open({ name: 'Retired.md' })
  await act(async () => { retired.type('2'); retireUnifiedPath('Retired.md') })
  expect(saveOpenMdEditors()).toBeNull()
  const closed = await open({ name: 'Closed.md' })
  await closed.close()
  expect(saveOpenMdEditors()).toBeNull()
  expect(report.mock.calls).toEqual([[1], [0], [1], [0]])
  expect(write).not.toHaveBeenCalled()
  const active = await open({ name: 'Active.md' })
  const ack = vi.fn()
  await act(async () => { active.type('1'); await quit().then(ack) })
  expect(write.mock.calls).toEqual([['Active.md', 'Draft1\n', { base: textFingerprint(disk) }]])
  expect(ack).toHaveBeenCalledOnce()
})

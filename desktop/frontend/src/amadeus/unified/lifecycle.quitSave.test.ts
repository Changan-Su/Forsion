// @vitest-environment happy-dom
import { undo } from '@milkdown/kit/prose/history'
import type { EditorView } from '@milkdown/kit/prose/view'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { textFingerprint } from '@amadeus-shared/writeConflict'

const { read, write } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('../api', () => ({ amadeus: { readTextFile: read, writeTextFile: write, listPages: async () => [] } }))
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
const { readDraft } = await import('./writeSafety')

const path = 'Work.md'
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
  expect(view.state.doc.textContent).toBe(splitFm(initial).body.trimEnd())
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

function holdWrite() {
  let finish!: () => void
  write.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  return finish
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

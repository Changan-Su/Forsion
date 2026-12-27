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
}
vi.stubGlobal('tangu', bridge)
const { usePageStore } = await import('../store/pageStore')
const { useMdMarkStore } = await import('../store/mdMarkStore')
const { UnifiedPage } = await import('./UnifiedPage')
const { registerUnifiedPipe, retireUnifiedPath, unifiedBody } = await import('./lifecycle')
const { saveOpenMdEditors } = await import('../../views/openMdEditors')
const { readDraft } = await import('./writeSafety')

const path = 'Work.md'
// 撤销后序列化的段落带换行，原文也带换行才能让撤销结果逐字等于在途写入的旧基线。
const disk = 'Draft\n'
const off: Array<() => void> = []
let host: HTMLElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('tangu', bridge)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  report.mockClear()
  read.mockReset().mockResolvedValue(disk)
  write.mockReset().mockResolvedValue({ ok: true })
  usePageStore.setState({ vaultRoot: 'Notes', onlineVault: null, activePage: null, activeNotePath: path })
  useMdMarkStore.setState({ load: vi.fn(async () => {}) })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  while (off.length) off.pop()!()
  await act(async () => { root.unmount() })
  host.remove()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function open(readOnly = false, initial = disk) {
  const probe = {} as { view(): EditorView }
  await act(async () => {
    root.render(createElement(UnifiedPage, { path, initial, diskRaw: disk, compact: true, readOnly, probe }))
  })
  const view = probe.view()
  expect(view.state.doc.textContent).toBe(initial.trimEnd())
  return {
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
  await open(false, 'Converted')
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
  await act(async () => {
    page.type('1')
    page.undo()
    await quit()
  })
  expect(write).not.toHaveBeenCalled()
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

it('keeps the original text on a failed mount read and the edited draft on failed saves, then replies', async () => {
  read.mockResolvedValue(null)
  write.mockRejectedValue(new Error('Offline'))
  const page = await open()
  expect(read).toHaveBeenCalledWith(path)
  await act(async () => { await quit() })
  expect(write).not.toHaveBeenCalled()
  await act(async () => { page.type('1'); await quit() })
  expect(write.mock.calls.map(([, text]) => text)).toEqual(['Draft1\n', 'Draft1\n', 'Draft1\n'])
  expect(readDraft('Notes', path)?.text).toBe('Draft1\n')
  expect(host.querySelector('[data-save="failed"]')).toBeTruthy()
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
  await open(true)
  expect(saveOpenMdEditors()).toBeNull()
  expect(report).not.toHaveBeenCalled()
  await act(async () => { root.render(null) })
  await open()
  retireUnifiedPath(path)
  expect(saveOpenMdEditors()).toBeNull()
  await act(async () => { root.render(null) })
  await open()
  await act(async () => { root.render(null) })
  expect(saveOpenMdEditors()).toBeNull()
  expect(report.mock.calls).toEqual([[1], [0], [1], [0]])
  expect(write).not.toHaveBeenCalled()
})

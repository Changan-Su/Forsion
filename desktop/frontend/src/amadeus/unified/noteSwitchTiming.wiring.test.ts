// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Editor } from '@milkdown/kit/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as timing from './noteSwitchTiming'
import * as router from './router'
import { writeNoteLocked } from './viewMemory'

const { read, write, onExternalChange } = vi.hoisted(() => ({
  read: vi.fn<(path: string) => Promise<string | null>>(),
  write: vi.fn(),
  onExternalChange: vi.fn<(notify: (path: string) => void) => () => void>(() => () => {}),
}))
vi.mock('../api', () => ({ amadeus: { readTextFile: read, writeTextFile: write, onExternalChange, listPages: async () => [] } }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const { MAIN_SCOPE, usePageStore } = await import('../store/pageStore')
const { AmadeusEditorView } = await import('../../amadeusViews')
const { UnifiedPage } = await import('./UnifiedPage')
let host: HTMLElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  read.mockReset().mockResolvedValue('Draft')
  write.mockReset()
  onExternalChange.mockClear()
  usePageStore.setState({ vaultRoot: 'Notes', onlineVault: null, activePage: null, pages: ['Work.md', 'Notes.md'] })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  localStorage.clear()
  timing.clearRecentNoteSwitchTimings()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function open(notePath: string) {
  const params = { notePath, miniSurface: true }
  const leaf = { id: MAIN_SCOPE, type: 'amadeus-editor', loc: 'main' as const, params, setTitle: vi.fn(), setParams: vi.fn(), close: vi.fn() }
  await act(async () => { root.render(createElement(AmadeusEditorView, { leaf, params })) })
}

async function frame() {
  await act(async () => { vi.advanceTimersToNextFrame() })
}

function windowTimings() {
  return (window as unknown as { __amadeusNoteSwitchTimings: typeof timing.getRecentNoteSwitchTimings }).__amadeusNoteSwitchTimings()
}

it('starts before the route read and records each milestone once through the mounted editor', async () => {
  const begin = vi.spyOn(timing, 'beginNoteSwitchTiming')
  const mark = vi.spyOn(timing, 'markNoteSwitchTiming')
  const classify = vi.spyOn(router, 'routeNote')
  const first = deferred<string>()
  const second = deferred<string>()
  read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  await open('Work.md')
  expect(read).toHaveBeenCalledTimes(1)
  expect(begin).toHaveBeenCalledBefore(read)
  expect(mark).not.toHaveBeenCalled()
  await act(async () => { first.resolve('Draft') })
  expect(mark).toHaveBeenCalledBefore(classify)
  expect(mark.mock.calls[0][1]).toBe('routeRead')
  expect(read).toHaveBeenCalledTimes(2)
  expect(host.querySelector('.ProseMirror')?.textContent).toBe('Draft')
  expect(timing.getRecentNoteSwitchTimings()[0].order).toEqual(['switchStart', 'routeRead', 'editorConstructed', 'bodyParsed'])
  await frame()
  expect(timing.getRecentNoteSwitchTimings()[0].order.at(-1)).toBe('firstPaint')
  await act(async () => { onExternalChange.mock.calls[0][0]('Work.md') })
  expect(read).toHaveBeenCalledTimes(3)
  expect(timing.getRecentNoteSwitchTimings()[0].stages.secondRead).toBeNull()
  await act(async () => { second.resolve('Draft') })
  await frame()
  expect(timing.getRecentNoteSwitchTimings().map(s => s.order)).toEqual([timing.NOTE_SWITCH_STAGES])
  expect(begin).toHaveBeenCalledTimes(1)
  expect(mark.mock.calls.map(([, stage]) => stage)).toEqual(timing.NOTE_SWITCH_STAGES.slice(1))
})

it('keeps three routed switches separate, including a return to the first path', async () => {
  const paths = ['Notes.md', 'Work.md', 'Notes.md']
  for (const [index, path] of paths.entries()) {
    await open(path)
    await frame()
    expect(windowTimings()).toHaveLength(index + 1)
  }
  expect(read.mock.calls.map(([path]) => path)).toEqual(paths.flatMap(path => [path, path]))
  for (const sample of windowTimings()) {
    expect(Object.keys(sample).sort()).toEqual(['order', 'segments', 'stages'])
    expect(sample.order).toHaveLength(6)
    expect(new Set(sample.order)).toEqual(new Set(timing.NOTE_SWITCH_STAGES))
  }
})

it.each(['before', 'after'])('omits note names when the mount read ends %s an account change in the same window', async when => {
  const path = '客户甲/报价.md'
  const vault = { kind: 'online' as const, account: 'A', vaultId: 'notes', libraryId: 'notes', prefix: 'Amadeus/', name: 'Notes' }
  usePageStore.setState({ vaultRoot: 'cloud://notes', onlineVault: vault, pages: [path] })
  const second = deferred<string>()
  read.mockResolvedValueOnce('Draft').mockReturnValueOnce(second.promise)
  await open(path)
  await frame()
  expect(host.querySelector('.ProseMirror')?.textContent).toBe('Draft')
  if (when === 'before') await act(async () => { second.resolve('Draft') })
  const pending = timing.beginNoteSwitchTiming(path)
  await act(async () => { root.render(null) })
  usePageStore.setState({ onlineVault: { ...vault, account: 'B' }, pages: [] })
  pending.commit()
  if (when === 'after') await act(async () => { second.resolve('Draft') })

  const samples = windowTimings()
  expect(samples.map(s => s.order)).toEqual([timing.NOTE_SWITCH_STAGES, ['switchStart']])
  for (const sample of samples) expect(sample).not.toHaveProperty('path')
  expect(JSON.stringify(samples)).not.toMatch(/客户甲|报价/)
})

it('keeps the actual order and nonnegative intervals when the mount read finishes before creation', async () => {
  const gate = deferred<void>()
  const editor = Editor.make()
  const create = editor.create
  vi.spyOn(editor, 'create').mockImplementationOnce(async () => { await gate.promise; return create() })
  vi.spyOn(Editor, 'make').mockReturnValueOnce(editor)
  await open('Work.md')
  expect(read).toHaveBeenCalledTimes(2)
  const [pending] = timing.getRecentNoteSwitchTimings()
  expect(pending.order).toEqual(['switchStart', 'routeRead', 'secondRead'])
  expect(pending.stages.bodyParsed).toBeNull()
  await frame()
  await act(async () => { gate.resolve() })
  await frame()
  const [done] = timing.getRecentNoteSwitchTimings()
  expect(done.order.at(-1)).toBe('firstPaint')
  expect(done.order.indexOf('secondRead')).toBeLessThan(done.order.indexOf('bodyParsed'))
  expect(Object.values(done.segments).every(ms => ms !== null && ms >= 0)).toBe(true)
})

it('timestamps parsing before the view finishes mounting, but only publishes it after success', async () => {
  const gate = deferred<void>()
  const second = deferred<string>()
  read.mockResolvedValueOnce('Draft').mockReturnValueOnce(second.promise)
  const editor = Editor.make()
  const create = editor.create
  vi.spyOn(editor, 'create').mockImplementationOnce(async () => {
    const instance = await create()
    await gate.promise
    return instance
  })
  vi.spyOn(Editor, 'make').mockReturnValueOnce(editor)
  await open('Work.md')
  expect(host.querySelector('.ProseMirror')?.textContent).toBe('Draft')
  expect(timing.getRecentNoteSwitchTimings()[0].stages.bodyParsed).toBeNull()
  await frame()
  await act(async () => { second.resolve('Draft') })
  await act(async () => { gate.resolve() })
  await frame()
  expect(timing.getRecentNoteSwitchTimings()[0].order).toEqual([
    'switchStart', 'routeRead', 'editorConstructed', 'bodyParsed', 'secondRead', 'firstPaint',
  ])
})

it('does not report parsing or a frame when editor creation rejects', async () => {
  const failure = new Error('Creation failed')
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const editor = Editor.make()
  vi.spyOn(editor, 'create').mockRejectedValueOnce(failure)
  vi.spyOn(Editor, 'make').mockReturnValueOnce(editor)
  await open('Work.md')
  await frame()
  expect(error).toHaveBeenCalledWith(failure)
  const [sample] = timing.getRecentNoteSwitchTimings()
  expect(sample.stages.bodyParsed).toBeNull()
  expect(sample.stages.firstPaint).toBeNull()
  expect(host.querySelector('.ProseMirror')).toBeNull()
})

it('still displays the note if the timing probe throws', async () => {
  const mark = vi.fn(() => { throw new Error('Timing failed') })
  vi.spyOn(timing, 'beginNoteSwitchTiming').mockImplementation(path => ({ ...timing.createNoteSwitchTiming(path), mark }))
  const first = deferred<string>()
  read.mockReturnValueOnce(first.promise)
  await open('Work.md')
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => { first.resolve('Draft') })
  expect(host.querySelector('.ProseMirror')?.textContent).toBe('Draft')
  await frame()
  expect(host.querySelector('.ProseMirror')?.textContent).toBe('Draft')
  await act(async () => { root.render(null) })
  expect(mark).toHaveBeenCalled()
  expect(read.mock.calls.map(([path]) => path)).toEqual(['Work.md', 'Work.md'])
  expect(write).not.toHaveBeenCalled()
  expect(windowTimings().map(s => s.order)).toEqual([['switchStart']])
  expect(windowTimings()[0]).not.toHaveProperty('path')
})

it('leaves the frame unknown if scheduling the timing callback fails', async () => {
  const fail = vi.fn(() => { throw new Error('Frame unavailable') })
  vi.spyOn(timing, 'beginNoteSwitchTiming').mockImplementation(path => {
    const sample = timing.createNoteSwitchTiming(path)
    return { ...sample, mark(stage, at) {
      sample.mark(stage, at)
      if (stage === 'bodyParsed') vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementationOnce(fail)
    } }
  })
  await open('Work.md')
  await frame()
  expect(fail).toHaveBeenCalledTimes(1)
  expect(timing.getRecentNoteSwitchTimings()[0].stages.firstPaint).toBeNull()
  expect(host.querySelector('.ProseMirror')?.textContent).toBe('Draft')
})

it('drops superseded and unreadable routes and preserves the body on a null mount read', async () => {
  const first = deferred<string>()
  read.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('Read failed'))
  await open('Work.md')
  await open('Notes.md')
  await act(async () => { first.resolve('Draft') })
  expect(timing.getRecentNoteSwitchTimings()).toEqual([])
  expect(host.querySelector('.ProseMirror')).toBeNull()
  read.mockResolvedValueOnce('Draft').mockResolvedValueOnce(null)
  await open('Work.md')
  await frame()
  expect(timing.getRecentNoteSwitchTimings()).toHaveLength(1)
  expect(read.mock.calls.at(-1)?.[0]).toBe('Work.md')
  expect(host.querySelector('.ProseMirror')?.textContent).toBe('Draft')
  expect(write).not.toHaveBeenCalled()
})

it('does not count a standalone preview or a lock remount as a switch', async () => {
  await act(async () => { root.render(createElement(UnifiedPage, { path: 'Work.md', initial: 'Draft', compact: true, readOnly: true })) })
  await frame()
  expect(timing.getRecentNoteSwitchTimings()).toEqual([])
  await open('Work.md')
  await frame()
  const editor = host.querySelector('.ProseMirror')
  expect(editor).toBeTruthy()
  await act(async () => { writeNoteLocked('Notes', 'Work.md', true) })
  await frame()
  expect(host.querySelector('.ProseMirror')).not.toBe(editor)
  expect(timing.getRecentNoteSwitchTimings()).toHaveLength(1)
})

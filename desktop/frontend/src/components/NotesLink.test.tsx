// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocaleGlobal } from '../i18n'
import type { UnitNotesLink } from '../types'
import { NotesLinkCard, NotesLinkRow } from './NotesLink'
import { resetNotesLink } from './notesLinkStore'

let root: Root, host: HTMLElement, state: UnitNotesLink | null
const read = vi.fn(async (details?: boolean): Promise<UnitNotesLink | null> => state && { ...state, ...(details && state.state === 'disconnected' ? { cloud: size } : {}) })
const connect = vi.fn(async (): Promise<UnitNotesLink> => (state = { state: 'connected', merging: true, progress: null, error: null }))
let size: UnitNotesLink['cloud'] = { files: 821, bytes: 303 * 1024 * 1024 }
const q = (s: string) => document.querySelector<HTMLElement>(s)
const card = () => q('.notes-link-card'), row = () => q('.t2s-special'), dialog = () => q('dialog')
const press = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() })
const mount = async (next: UnitNotesLink | null, tangu: object = { notesLink: read, connectNotes: connect }) => {
  state = next
  window.tangu = tangu as never
  await act(async () => { root.render(<><NotesLinkCard /><NotesLinkRow /></>) })
}
const tick = (ms = 2000) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute('open', '') }
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers(); read.mockClear(); connect.mockClear(); setLocaleGlobal('zh'); size = { files: 821, bytes: 303 * 1024 * 1024 }
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); resetNotesLink(); vi.useRealTimers(); delete (window as { tangu?: unknown }).tangu })

describe('connect my notes', () => {
  it('not connected: a card and a row, read once without asking for the cloud size', async () => {
    await mount({ state: 'disconnected', localFiles: 0 })
    expect(card()!.textContent).toBe('你的笔记还没连过来这里是空的，写下的只留在我的岛上。连接我的笔记')
    expect(row()!.textContent).toBe('连接我的笔记')
    expect(card()!.querySelector('.primary')).toBeNull()
    await tick(20_000)
    expect(read.mock.calls).toEqual([[false]])
  })
  it('confirming: says what connecting does, with the size and the files already here', async () => {
    await mount({ state: 'disconnected', localFiles: 3 })
    expect(card()!.textContent).not.toContain('这里是空的')
    await press(card()!.querySelector('button'))
    expect(read).toHaveBeenLastCalledWith(true)
    const text = dialog()!.textContent!
    for (const part of ['821 个文件 · 303 MB，第一次要几分钟', '以后一直双向同步', '这里的 Agent 能读写这些笔记', '这里已有的 3 个文件会合进去', '连上后暂时不能断开']) expect(text).toContain(part)
    expect(connect).not.toHaveBeenCalled()
    await press([...dialog()!.querySelectorAll('button')].find((b) => b.textContent === '先不连'))
    expect(dialog()).toBeNull()
  })
  it('confirming: no size and no local files', async () => {
    size = null
    await mount({ state: 'disconnected', localFiles: 0 })
    await press(row())
    expect(dialog()!.textContent).toContain('第一次可能要几分钟')
    expect(dialog()!.textContent).not.toContain('会合进去')
  })
  it('connecting: waits at once, sends one request, then shows the download until it is done', async () => {
    await mount({ state: 'disconnected', localFiles: 0 })
    await press(row())
    let answer!: () => void
    connect.mockImplementationOnce(() => new Promise((ok) => { answer = () => ok(state = { state: 'connected', merging: true, progress: { done: 312, total: 821 }, error: null }) }))
    const go = dialog()!.querySelector<HTMLButtonElement>('[data-primary]')!
    await press(go); await press(go)
    expect([go.disabled, go.textContent, connect.mock.calls.length]).toEqual([true, '正在连接', 1])
    await act(async () => answer())
    expect(dialog()).toBeNull()
    expect(card()!.textContent).toBe('正在下载你的笔记312 / 821 个文件。离开这里也会接着下。')
    expect(q('.sync-setup-bar i')!.style.width).toBe('38%')
    expect(row()!.textContent).toBe('正在同步 312 / 821')
    expect(row()!.tagName).toBe('DIV')
    state = { state: 'connected' }
    await tick()
    expect([card(), row()]).toEqual([null, null])
    const reads = read.mock.calls.length
    await tick(20_000)
    expect(read.mock.calls.length).toBe(reads)
  })
  it('sync problem: both places say it is retrying, and recover by themselves', async () => {
    await mount({ state: 'connected', merging: true, progress: null, error: 'offline' })
    expect(card()!.textContent).toContain('连不上云端，正在重试。')
    expect(row()!.textContent).toBe('同步出错，正在重试')
    state = { state: 'connected', merging: true, progress: { done: 1, total: 2 }, error: null }
    await tick()
    expect(row()!.textContent).toBe('正在同步 1 / 2')
  })
  it('unknown: one line, nothing to click', async () => {
    await mount({ state: 'unknown' })
    expect(card()).toBeNull()
    expect(row()!.textContent).toBe('读不到同步状态')
    expect(host.querySelector('button')).toBeNull()
  })
  it('a failed click is explained in the dialog and can be repeated', async () => {
    await mount({ state: 'disconnected', localFiles: 0 })
    await press(row())
    connect.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'FAILED' }))
    await press(dialog()!.querySelector('[data-primary]'))
    expect(q('[role="alert"]')!.textContent).toBe('没连上，可以再试一次。')
    await press(dialog()!.querySelector('[data-primary]'))
    expect(connect).toHaveBeenCalledTimes(2)
    expect(dialog()).toBeNull()
    expect(card()!.textContent).toContain('正在下载你的笔记')
  })
  it('a lost answer is checked against the Unit before it is called a failure', async () => {
    await mount({ state: 'disconnected', localFiles: 0 })
    await press(row())
    connect.mockImplementationOnce(async () => { state = { state: 'connected', merging: true }; throw new Error('timeout') })
    await press(dialog()!.querySelector('[data-primary]'))
    expect(dialog()).toBeNull()
    expect(row()!.textContent).toBe('正在同步')
  })
  it('shows nothing when already connected, when the Unit has no answer, and on any other page', async () => {
    await mount({ state: 'connected' })
    expect(host.textContent).toBe('')
    await act(async () => root.unmount()); resetNotesLink(); root = createRoot(host)
    await mount(null)
    expect(host.textContent).toBe('')
    await act(async () => root.unmount()); resetNotesLink(); root = createRoot(host)
    await mount({ state: 'disconnected' }, {})
    expect(host.textContent).toBe('')
  })
})

// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { FeedbackModal } from './FeedbackModal'
import { buildFeedbackReport, FEEDBACK_LOG_LIMIT } from '../services/feedbackReport'

vi.mock('../stores/appStore', () => {
  const useApp = create(() => ({ feedbackDraft: 'A problem to report', setPendingDraft: vi.fn(), toast: vi.fn() }))
  return { useApp }
})
vi.mock('@lcl/engine', () => ({ useWorkspace: { getState: () => ({ openView: vi.fn() }) } }))
vi.mock('../services/feedbackReport', () => ({ buildFeedbackReport: vi.fn(), FEEDBACK_LOG_LIMIT: 5 * 1024 * 1024, FEEDBACK_TEXT_LIMIT: 9000 }))
vi.mock('../i18n', () => ({ registerMessages: () => {}, useI18n: () => ({ t: (key: string) => key }) }))
import { useApp } from '../stores/appStore'

let container: HTMLDivElement, root: Root
const report = { json: '{"evidence":"reviewed"}', bytes: 23, filename: 'feedback.json', missing: [], truncated: false }
const onClose = vi.fn()
const submitFeedback = vi.fn()
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }
const button = (key: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === key)!
async function click(key: string) { await act(async () => { button(key).click() }) }
async function render(session: any = null) {
  await act(async () => root.render(React.createElement(FeedbackModal, { cfg: { backendUrl: 'stub', token: '' } as any, activeSession: session, onClose })))
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.mocked(buildFeedbackReport).mockReset().mockResolvedValue(report)
  submitFeedback.mockReset().mockResolvedValue({ ok: true, id: 'ticket-42' }); onClose.mockReset()
  useApp.setState({ feedbackDraft: 'A problem to report' })
  window.tangu = { submitFeedback, exportActivity: vi.fn() } as any
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); delete window.tangu; vi.unstubAllGlobals() })

it('sends the exact previewed snapshot and leaves success visible until dismissed', async () => {
  await render()
  await click('feedback.preview')
  expect(container.querySelector('pre')?.textContent).toBe(report.json)
  await click('feedback.submit')
  expect(submitFeedback).toHaveBeenCalledWith(expect.objectContaining({ sessionLogJson: report.json }))
  expect(buildFeedbackReport).toHaveBeenCalledTimes(1)
  expect(container.textContent).toContain('feedback.successTitle')
  expect(onClose).not.toHaveBeenCalled()
  expect(useApp.getState().feedbackDraft).toBe('')
  await click('feedback.done')
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('retains the draft on thrown IPC errors and supports retry', async () => {
  submitFeedback.mockRejectedValueOnce(new Error('network'))
  await render(); await click('feedback.submit')
  expect(container.querySelector('[role="alert"]')).toBeTruthy()
  expect(useApp.getState().feedbackDraft).toBe('A problem to report')
  await click('feedback.retry')
  expect(submitFeedback).toHaveBeenCalledTimes(2)
})

it('blocks dismissal and duplicate submissions while a request is in flight', async () => {
  const pending = deferred<any>(); submitFeedback.mockReturnValue(pending.promise)
  await render(); await click('feedback.submit')
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    container.querySelector<HTMLElement>('.feedback-overlay')!.click()
    container.querySelector<HTMLElement>('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
  })
  expect(onClose).not.toHaveBeenCalled()
  expect(submitFeedback).toHaveBeenCalledTimes(1)
  await act(async () => pending.resolve({ ok: true }))
})

it('invalidates a stale attachment as soon as its selection changes', async () => {
  const old = deferred<typeof report>(); const latest = deferred<typeof report>()
  vi.mocked(buildFeedbackReport).mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise)
  await render({ id: 'A', title: 'A' })
  await act(async () => container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click())
  await act(async () => old.resolve(report))
  expect(button('feedback.submit').disabled).toBe(true)
  await act(async () => latest.resolve({ ...report, json: '{"new":true}' }))
  await render({ id: 'B', title: 'B' })
  await click('feedback.submit')
  expect(submitFeedback.mock.calls[0][0].sessionLogJson).toBe('{"new":true}')
  expect(vi.mocked(buildFeedbackReport).mock.calls[1][1]?.id).toBe('A')
})

it('includes the linked conversation by default and leaves it off without one', async () => {
  await render({ id: 'A', title: 'A' })
  expect(container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].checked).toBe(true)
  expect(vi.mocked(buildFeedbackReport).mock.calls[0][2]).toMatchObject({ conversation: true })
  await act(async () => root.unmount()); root = createRoot(container)
  vi.mocked(buildFeedbackReport).mockClear()
  await render()
  const box = container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1]
  expect(box.checked).toBe(false); expect(box.disabled).toBe(true)
  expect(vi.mocked(buildFeedbackReport).mock.calls[0][2]).toMatchObject({ conversation: false })
})

it('blocks oversize reports and permits an explicit text-only submission', async () => {
  vi.mocked(buildFeedbackReport).mockResolvedValue({ ...report, bytes: FEEDBACK_LOG_LIMIT + 1 })
  await render()
  expect(button('feedback.submit').disabled).toBe(true)
  expect(container.textContent).toContain('feedback.tooLarge')
  await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  await click('feedback.submit')
  expect(submitFeedback.mock.calls[0][0].sessionLogJson).toBeUndefined()
})

it('exports the report to a file, oversize ones included', async () => {
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:report'), revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL, revokeObjectURL }))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.mocked(buildFeedbackReport).mockResolvedValue({ ...report, bytes: FEEDBACK_LOG_LIMIT + 1 })
  await render()
  await act(async () => button('feedback.export').click())
  expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob)
  expect(click).toHaveBeenCalledTimes(1)
  click.mockRestore()
})

async function choose(files: File[]) {
  const input = container.querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    expect(container.querySelector('.feedback-tools .spin')).toBeNull()
  })
}

it('keeps files on legacy provider rejection and retries together with the exact report', async () => {
  await render()
  expect(container.querySelector('.feedback-summary button')?.getAttribute('aria-expanded')).toBe('false')
  await choose([new File(['hi'], 'details.log'), new File(['{}'], 'details.json')])
  expect(container.querySelectorAll('.feedback-chip')).toHaveLength(2)
  submitFeedback.mockResolvedValueOnce({ ok: false, error: 'empty' })
  await click('feedback.submit')
  expect(container.textContent).toContain('feedback.update')
  expect(submitFeedback.mock.calls[0][0]).toMatchObject({
    description: '', sessionLogJson: report.json,
    fileSubmission: { description: expect.stringContaining('A problem'), files: [
      { filename: 'details.log', mime_type: 'text/plain', size: 2, data_base64: 'aGk=' },
      { filename: 'details.json', mime_type: 'application/json', size: 2, data_base64: 'e30=' },
    ] },
  })
  await click('feedback.retry')
  expect(submitFeedback.mock.calls[1]).toEqual(submitFeedback.mock.calls[0])
})

it('reserves a report slot and never evicts a file on re-enabling diagnostics', async () => {
  await render()
  const five = Array.from({ length: 5 }, (_, i) => new File(['x'], i + '.txt'))
  await choose(five)
  expect(container.textContent).toContain('feedback.full')
  await click('feedback.review')
  const box = container.querySelector<HTMLInputElement>('input[type=checkbox]')!
  await act(async () => box.click())
  await choose(five)
  await act(async () => box.click())
  expect(container.querySelectorAll('.feedback-chip')).toHaveLength(5)
  expect(button('feedback.submit').disabled).toBe(true)
  await act(async () => container.querySelector<HTMLButtonElement>('.feedback-chip button')!.click())
  expect(button('feedback.submit').disabled).toBe(false)
})

it('rejects invalid batches atomically', async () => {
  await render()
  for (const bad of [new File(['x'], 'test.zip'), new File([], 'empty.txt'), new File([new Uint8Array(5242881)], 'large.png')]) {
    await choose([new File(['ok'], 'notes.txt'), bad])
    expect(container.textContent).toContain('feedback.invalidFile')
    expect(container.querySelector('.feedback-chip')).toBeNull()
  }
})

it('blocks a stale opener and clears its text before another account can submit', async () => {
  useApp.setState({ authInfo: { accountId: 'new' } as never })
  await act(async () => root.render(React.createElement(FeedbackModal, {
    cfg: {} as never, openerAccount: 'old', activeSession: null, onClose,
  })))
  expect(container.textContent).toContain('feedback.accountChanged')
  expect(container.querySelector('textarea')).toBeNull()
  expect(useApp.getState().feedbackDraft).toBe('')
  expect(buildFeedbackReport).not.toHaveBeenCalled()
  useApp.setState({ authInfo: null })
})

it('confirms only once for Escape followed by native unload', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  await render()
  await choose([new File(['hi'], 'details.log')])
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(onClose).toHaveBeenCalledTimes(1)
  confirm.mockRestore()
})

// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { createFilesApi } from './filesCtx'

const bridge = { stat: vi.fn(), thumbnail: vi.fn(), dragPrepare: vi.fn(async () => ({ ready: 7 as number | null, missing: [] as string[] })), dragBegin: vi.fn(async () => ({ started: 1, missing: [] as string[] })) }
const mouse = (type: string): void => { window.dispatchEvent(new MouseEvent(type, { button: 0 })) }
const files = () => createFilesApi(() => true)!
beforeEach(() => {
  ;(window as unknown as { tangu: unknown }).tangu = { getPathForFile: () => '/x', pluginFiles: bridge }
  vi.clearAllMocks()
  files(); mouse('mouseup')
})

it('drags while the button is down, and only then', async () => {
  expect(await files().startDrag({ paths: ['/a'] })).toEqual({ started: 0, missing: [], released: true })
  expect(bridge.dragPrepare).not.toHaveBeenCalled()
  mouse('mousedown')
  expect(await files().startDrag({ paths: ['/a'] })).toEqual({ started: 1, missing: [] })
  expect(bridge.dragBegin).toHaveBeenCalledWith(7)
  // the page never sees the release of a system drag, so a later call without a press must not start another one
  expect(await files().startDrag({ paths: ['/a'] })).toMatchObject({ started: 0, released: true })
})
it('letting go while the files are being prepared cancels it', async () => {
  mouse('mousedown')
  bridge.dragPrepare.mockImplementationOnce(async () => { mouse('mouseup'); return { ready: 8, missing: [] } })
  expect(await files().startDrag({ paths: ['/a'] })).toEqual({ started: 0, missing: [], released: true })
  expect(bridge.dragBegin).not.toHaveBeenCalled()
})
it('a field losing focus on the press does not count as letting go', async () => {
  const input = document.body.appendChild(document.createElement('input'))
  input.focus(); mouse('mousedown'); input.blur()
  expect(await files().startDrag({ paths: ['/a'] })).toMatchObject({ started: 1 })
})
it('nothing there to drag is not the same as letting go', async () => {
  mouse('mousedown')
  bridge.dragPrepare.mockResolvedValueOnce({ ready: null, missing: ['/a'] })
  expect(await files().startDrag({ paths: ['/a'] })).toEqual({ started: 0, missing: ['/a'] })
})

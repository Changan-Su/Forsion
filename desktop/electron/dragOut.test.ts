// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { createDragOut, type DragOutSteps } from './dragOut'

const steps = {
  prepare: vi.fn<DragOutSteps['prepare']>(async () => ({ ready: 7, missing: [] })),
  begin: vi.fn<DragOutSteps['begin']>(async () => ({ started: 1, missing: [] })),
}
const drag = createDragOut(steps)
const mouse = (type: string): void => { window.dispatchEvent(new MouseEvent(type, { button: 0 })) }
const a = { paths: ['/a'] }
beforeEach(() => { mouse('mouseup'); vi.clearAllMocks() })

it('drags while the button is down, and only then', async () => {
  expect(await drag(a)).toEqual({ started: 0, missing: [], released: true })
  expect(steps.prepare).not.toHaveBeenCalled()
  mouse('mousedown')
  expect(await drag(a)).toEqual({ started: 1, missing: [] })
  expect(steps.begin).toHaveBeenCalledWith(7)
  // the page never sees the release of a system drag, so a later call without a press must not start another one
  expect(await drag(a)).toMatchObject({ started: 0, released: true })
})
it.each(['mouseup', 'dragend'])('%s while the files are being prepared cancels it', async (type) => {
  mouse('mousedown')
  steps.prepare.mockImplementationOnce(async () => { mouse(type); return { ready: 8, missing: [] } })
  expect(await drag(a)).toEqual({ started: 0, missing: [], released: true })
  expect(steps.begin).not.toHaveBeenCalled()
})
it('letting go before the path is known asks for nothing, even with the button down again by then', async () => {
  let known!: (v: typeof a) => void
  mouse('mousedown')
  const reply = drag(new Promise((r) => { known = r }))
  mouse('mouseup'); mouse('mousedown')
  known(a)
  expect(await reply).toEqual({ started: 0, missing: [], released: true })
  expect(steps.prepare).not.toHaveBeenCalled()
})
it('waits for a path that is still on its way; none after all means no drag', async () => {
  mouse('mousedown')
  expect(await drag(Promise.resolve(null))).toEqual({ started: 0, missing: [] })
  expect(steps.prepare).not.toHaveBeenCalled()
  expect(await drag(Promise.resolve(a))).toMatchObject({ started: 1 })
  expect(steps.prepare).toHaveBeenCalledWith(a)
})
it('a field losing focus on the press does not count as letting go', async () => {
  const input = document.body.appendChild(document.createElement('input'))
  input.focus(); mouse('mousedown'); input.blur()
  expect(await drag(a)).toMatchObject({ started: 1 })
})
it('nothing there to drag is not the same as letting go', async () => {
  mouse('mousedown')
  steps.prepare.mockResolvedValueOnce({ ready: null, missing: ['/a'] })
  expect(await drag(a)).toEqual({ started: 0, missing: ['/a'] })
})

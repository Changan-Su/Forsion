// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { installBlankWindowDrag } from './blankWindowDrag'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
  delete document.documentElement.dataset.dvDragging
})

function setup() {
  const events = new Map<string, (e: unknown) => void>()
  vi.spyOn(window, 'addEventListener').mockImplementation((name, cb) => events.set(name, cb as (e: unknown) => void))
  const send = vi.fn(() => true)
  installBlankWindowDrag(send)
  document.body.innerHTML = '<aside class="t2s-side"><div class="t2s-scroll"><button>Open</button><span draggable="true">Row</span></div></aside>'
  const target = document.querySelector('.t2s-scroll')!
  Object.assign(target, { hasPointerCapture: () => false, setPointerCapture: vi.fn() })
  const fire = (name: string, props = {}) => events.get(name)!({
    target, pointerId: 1, isTrusted: true, pointerType: 'mouse', button: 0,
    buttons: name === 'pointerup' ? 0 : 1, screenX: 0, screenY: 0, ...props
  })
  return { send, fire, target }
}

it('preserves ordinary clicks and ignores rows, secondary buttons, touch and ongoing drops', () => {
  const { send, fire, target } = setup()
  for (const props of [{}, { target: target.firstChild }, { target: target.lastChild }, { button: 2 }, { shiftKey: true }, { pointerType: 'touch' }, { isTrusted: false }]) {
    fire('pointerdown', props)
    fire('pointerup', { screenX: Object.keys(props).length ? 20 : 4 })
  }
  document.documentElement.dataset.dvDragging = '1'
  fire('pointerdown')
  fire('pointermove', { screenX: 20 })
  expect(send).not.toHaveBeenCalled()
})

it('handles a coalesced release and consumes only its associated click', () => {
  const { send, fire } = setup()
  fire('pointerdown')
  fire('pointermove', { screenX: 12, buttons: 0 })
  fire('pointerup', { screenX: 12 })
  expect(send.mock.calls).toEqual([['start'], ['move', 12, 0], ['end']])
  const click = { detail: 1, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() }
  fire('click', click)
  fire('pointerdown')
  fire('pointerup')
  fire('click', click)
  expect(click.preventDefault).toHaveBeenCalledTimes(1)
})

it.each(['wheel', 'dragstart', 'pointercancel', 'blur', 'pagehide'])('cancels on %s', name => {
  const { send, fire } = setup()
  fire('pointerdown')
  fire('pointermove', { screenY: -5 })
  fire(name)
  fire('pointerup', { screenY: -40 })
  expect(send.mock.calls).toEqual([['start'], ['move', 0, -5], ['end']])
})

it('keeps clicks when the native window cannot move', () => {
  const { send, fire } = setup()
  send.mockReturnValue(false)
  fire('pointerdown')
  fire('pointermove', { screenX: 10 })
  fire('pointerup', { screenX: 12 })
  const click = { detail: 1, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() }
  fire('click', click)
  expect(send.mock.calls).toEqual([['start']])
  expect(click.preventDefault).not.toHaveBeenCalled()
})

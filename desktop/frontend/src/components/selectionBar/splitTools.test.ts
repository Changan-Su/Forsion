// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SelectionBar, type SelectionBarTrigger } from '@lcl/components'
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let root: Root | null = null
let host: HTMLDivElement | null = null
afterEach(async () => { if (root) await act(async () => root!.unmount()); host?.remove(); root = null; host = null })
async function mount() {
  const run = vi.fn(), open = vi.fn(), close = vi.fn()
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host)
  await act(async () => root!.render(React.createElement(SelectionBar, { tools: [{ id: 'underline', title: 'Underline', onRun: run, menu: { title: 'Underline color', onOpen: open } }], actions: [], moreLabel: 'More', onClose: close })))
  return { run, open, close, primary: host.querySelector<HTMLButtonElement>('[data-act="underline"]')!, arrow: host.querySelector<HTMLButtonElement>('[data-menu-for="underline"]')! }
}
describe('selection tools with a separate menu', () => {
  it('primary press acts once, secondary press passes its real anchor without running the primary', async () => {
    const { run, open, primary, arrow } = await mount()
    await act(async () => { primary.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })); primary.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
    expect(run).toHaveBeenCalledTimes(1); expect(open).not.toHaveBeenCalled()
    await act(async () => { arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })); arrow.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
    expect(run).toHaveBeenCalledTimes(1); expect(open).toHaveBeenCalledExactlyOnceWith(arrow)
  })
  it('ArrowRight opens a menu and keyboard click opens from the arrow; right click does neither', async () => {
    const { run, open, primary, arrow } = await mount()
    await act(async () => primary.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
    expect(open).toHaveBeenCalledWith(primary)
    await act(async () => arrow.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })))
    expect(open).toHaveBeenLastCalledWith(arrow)
    await act(async () => arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 })))
    expect(open).toHaveBeenCalledTimes(2); expect(run).not.toHaveBeenCalled()
  })
  it('a child menu consumes the first Escape, leaving the selection bar open until the next Escape', async () => {
    const { close } = await mount()
    const child = (event: KeyboardEvent) => { event.preventDefault(); event.stopPropagation() }
    document.addEventListener('keydown', child, { capture: true, once: true })
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(close).not.toHaveBeenCalled()
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('split plugin actions', () => {
  it.each(['plugins', 'more'])('one slot in %s, feedback belongs only to this selection', async (where) => {
    const run = vi.fn<(trigger: SelectionBarTrigger) => void>()
    const pin = vi.fn()
    host = document.body.appendChild(document.createElement('div')); root = createRoot(host)
    const render = (selection: string) => act(async () => {
      const action = { id: 'save', label: 'Save', split: { title: 'Choose', selection, run }, onRun: vi.fn(), pin: { title: 'Pin', on: false, onToggle: pin } }
      root!.render(React.createElement(SelectionBar, { actions: [], [where]: [action], moreLabel: 'More' }))
    })
    await render('one')
    const button = (selector: string) => host!.querySelector<HTMLButtonElement>(selector)!
    const click = (selector: string) => act(async () => { button(selector).click() })
    if (where === 'more') {
      await click('[data-act=more]')
      await click('[data-pin=save]')
      expect(pin).toHaveBeenCalledOnce()
    }
    const main = '[data-act=save], [data-ai=save]'
    await click(main)
    const primary = run.mock.calls[0][0]
    expect(primary.secondary).toBe(false)
    expect(primary.anchor).toBe(button(main))
    await act(async () => primary.confirm('Saved', 'Book'))
    expect(button(main).textContent).toBe('Saved')
    await click('[data-menu-for=save]')
    const secondary = run.mock.calls[1][0]
    expect(secondary.secondary).toBe(true)
    expect(secondary.anchor).toBe(button('[data-menu-for=save]'))
    expect(secondary.anchor.isConnected).toBe(true)
    expect(primary.signal.aborted).toBe(true)
    expect(run).toHaveBeenCalledTimes(2)
    await render('two')
    expect(secondary.signal.aborted).toBe(true)
    await act(async () => secondary.confirm('Late'))
    expect(button(main).textContent).toBe('Save')
  })
})

it('a second pointer press or keyboard activation closes a selection popover without re-opening it', async () => {
  const { openPluginPopover } = await import('../../amadeus/plugins/partsSurface')
  host = document.body.appendChild(document.createElement('div'))
  host.className = 'selbar-split'
  const arrow = host.appendChild(document.createElement('button'))
  const reopen = vi.fn(), close = vi.fn()
  arrow.addEventListener('mousedown', reopen)
  arrow.addEventListener('click', reopen)
  const open = () => openPluginPopover(arrow, { mount: () => {} }, (fn) => fn(), close)
  open()
  arrow.click()
  expect(close).toHaveBeenCalledOnce()
  open()
  arrow.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  arrow.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  expect(close).toHaveBeenCalledTimes(2)
  expect(reopen).not.toHaveBeenCalled()
})

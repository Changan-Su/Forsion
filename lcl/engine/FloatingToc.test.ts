// @vitest-environment happy-dom
import React, { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { FloatingToc } from './FloatingToc'

it('dims the rail after a scroll even if another batch of headings arrives before idle', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const scroll = document.body.appendChild(document.createElement('div'))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const render = (scanTrigger: number) => act(async () => root.render(createElement(FloatingToc, {
    scrollContainer: scroll, selector: 'h2', hideBelow: 0, scanTrigger,
  })))
  try {
    Object.defineProperty(scroll, 'clientHeight', { value: 500 })
    scroll.innerHTML = '<h2>First</h2><h2>Second</h2>'
    await render(1)
    await act(async () => { scroll.dispatchEvent(new Event('scroll')) })
    expect(host.querySelector('.lcl-ftoc.awake')).toBeTruthy()
    const third = scroll.appendChild(document.createElement('h2'))
    third.textContent = 'Third'
    third.getBoundingClientRect = () => new DOMRect(0, 300, 120, 24)
    await render(2)
    expect(host.querySelectorAll('.lcl-ftoc-tick')).toHaveLength(3)
    expect(host.querySelector('.lcl-ftoc.awake')).toBeTruthy()
    await act(async () => { vi.advanceTimersByTime(1600) })
    expect(host.querySelector('.lcl-ftoc')?.classList.contains('awake')).toBe(false)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    scroll.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

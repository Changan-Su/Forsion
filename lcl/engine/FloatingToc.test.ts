// @vitest-environment happy-dom
import React, { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { FloatingToc } from './FloatingToc'

it.each([true, false])('measures the initial gutter once with ResizeObserver available = %s', async (available) => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let deliver!: () => void
  const observe = vi.fn()
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', available ? class {
    constructor(callback: () => void) { deliver = callback }
    observe = observe
    disconnect = disconnect
  } : undefined)
  const scroll = document.body.appendChild(document.createElement('div'))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const rect = vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 720, 500))
  try {
    Object.defineProperty(scroll, 'clientHeight', { value: 500 })
    scroll.innerHTML = '<h2>First</h2><h2>Second</h2>'
    await act(async () => root.render(createElement(FloatingToc, { scrollContainer: scroll, selector: 'h2' })))
    if (available) {
      expect(observe).toHaveBeenCalledWith(scroll)
      expect(rect).not.toHaveBeenCalled()
      await act(async () => { deliver() })
    }
    expect(scroll.dataset.lclFtoc).toBe('left')
    expect(host.querySelectorAll('.lcl-ftoc-tick')).toHaveLength(2)
    if (available) {
      rect.mockReturnValue(new DOMRect(0, 0, 520, 500))
      await act(async () => { deliver() })
      expect(scroll.hasAttribute('data-lcl-ftoc')).toBe(false)
      expect(host.querySelector('.lcl-ftoc-hit')).toBeNull()
    }
  } finally {
    await act(async () => root.unmount())
    host.remove()
    scroll.remove()
    rect.mockRestore()
    vi.unstubAllGlobals()
  }
  if (available) expect(disconnect).toHaveBeenCalled()
})

it('measures the latest chat batch after layout and cancels pending measurements on unmount', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const pending = new Set<() => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(readonly callback: () => void) {}
    observe() { pending.add(this.callback) }
    disconnect() { pending.delete(this.callback) }
  })
  const scroll = document.body.appendChild(document.createElement('div'))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const render = (batch: number) => act(async () => root.render(createElement(FloatingToc, {
    scrollContainer: scroll, scanAfterLayout: true, scanTrigger: batch,
  })))
  try {
    Object.defineProperty(scroll, 'clientHeight', { value: 500 })
    scroll.innerHTML = '<h2>First</h2><h2>Second</h2>'
    const rect = vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 720, 500))
    await render(1)
    const [measureWidth] = pending
    await act(async () => measureWidth())
    rect.mockClear()
    const third = scroll.appendChild(document.createElement('h2'))
    third.textContent = 'Third'
    third.getBoundingClientRect = () => new DOMRect(0, 100, 120, 24)
    await render(2)
    expect(rect).not.toHaveBeenCalled()
    const scans = [...pending].filter(f => f !== measureWidth)
    expect(scans).toHaveLength(1)
    await act(async () => scans[0]())
    expect(rect).toHaveBeenCalledTimes(1)
    expect(host.querySelectorAll('.lcl-ftoc-tick')).toHaveLength(3)
    expect(pending.size).toBe(1)
    await render(3)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    scroll.remove()
    vi.unstubAllGlobals()
  }
  expect(pending.size).toBe(0)
})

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

// A detached rail still fades out, but asking for its animations during the
// conversation switch forces layout of the incoming conversation as well.
it.each(['finish', 'cancel', 'no animation', 'hide', 'hide during animation', 'detach'] as const)(
  'waits for a frame before inspecting the old rail and cleans up on %s', async (outcome) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const scroll = document.body.appendChild(document.createElement('div'))
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    let unmounted = false
    try {
      Object.defineProperty(scroll, 'clientHeight', { value: 500 })
      scroll.innerHTML = '<h2>First</h2><h2>Second</h2>'
      await act(async () => root.render(createElement(FloatingToc, {
        scrollContainer: scroll, selector: 'h2', hideBelow: 0,
      })))
      const rail = host.querySelector<HTMLElement>('.lcl-ftoc-rail')!
      const clone = rail.cloneNode(true) as HTMLElement
      let finish!: () => void, cancel!: () => void
      const finished = new Promise<void>((resolve, reject) => { finish = resolve; cancel = reject })
      const read = vi.fn(() => outcome === 'no animation' ? [] : [{ finished }])
      Object.defineProperty(clone, 'getAnimations', { value: read })
      vi.spyOn(rail, 'cloneNode').mockReturnValue(clone)
      vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
      await act(async () => root.unmount())
      unmounted = true
      expect(read).not.toHaveBeenCalled()
      expect(host.querySelector('[data-lcl-exit]')).toBe(clone)
      expect(clone.getAttribute('aria-hidden')).toBe('true')
      expect(clone.inert).toBe(true)
      expect(clone.style.pointerEvents).toBe('none')
      if (outcome === 'hide') document.dispatchEvent(new Event('visibilitychange'))
      if (outcome === 'detach') host.remove()
      vi.advanceTimersToNextFrame()
      if (outcome === 'hide' || outcome === 'detach') {
        expect(read).not.toHaveBeenCalled()
      } else {
        expect(read).toHaveBeenCalledTimes(1)
        if (outcome !== 'no animation') {
          expect(clone.isConnected).toBe(true)
          if (outcome === 'hide during animation') document.dispatchEvent(new Event('visibilitychange'))
          else if (outcome === 'finish') finish()
          else cancel()
          await act(async () => {})
        }
      }
      expect(host.childElementCount).toBe(0)
    } finally {
      if (!unmounted) await act(async () => root.unmount())
      host.remove()
      scroll.remove()
      vi.useRealTimers()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  },
)

it('commits a refreshed rail with the current section already marked and follows subsequent scrolling', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const scroll = document.body.appendChild(document.createElement('div'))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const marks: (string | undefined)[] = []
  const mark = () => host.querySelector<HTMLElement>('.lcl-ftoc-mark')?.style.getPropertyValue('--my')
  const render = (topOffset: number, scanTrigger = 0) => act(async () => root.render(createElement(React.Profiler, {
    id: 'rail', onRender() { if (host.querySelector('.lcl-ftoc-tick')) marks.push(mark()) },
  }, createElement(FloatingToc, { scrollContainer: scroll, hideBelow: 0, topOffset, scanTrigger }))))
  try {
    Object.defineProperty(scroll, 'clientHeight', { value: 500 })
    let top = 50
    const replace = (text: string) => {
      scroll.innerHTML = '<h2>First</h2><h2>' + text + '</h2>'
      scroll.lastElementChild!.getBoundingClientRect = () => new DOMRect(0, top, 80, 20)
    }
    replace('Second')
    await render(10)
    expect(mark()).toBe('3px')
    await render(60)
    expect(mark()).toBe('9px')
    top = 90
    await act(async () => { scroll.dispatchEvent(new Event('scroll')); vi.advanceTimersToNextFrame() })
    expect(mark()).toBe('3px')
    top = 30
    replace('Updated')
    await render(40, 1)
    expect(mark()).toBe('9px')
    // Click the old row before the observer rescans. At the destination there is no scroll to fix a stale key.
    await act(async () => { host.querySelector<HTMLButtonElement>('.lcl-ftoc-hit')!.click() })
    top = 40
    replace('Updated')
    await act(async () => { host.querySelectorAll<HTMLButtonElement>('.lcl-ftoc-item')[1].click() })
    expect(host.querySelector('[aria-current="location"]')?.textContent).toBe('Updated')
    expect(mark()).toBe('9px')
    expect(marks).not.toContain(undefined)
  } finally {
    await act(async () => root.unmount())
    scroll.remove()
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

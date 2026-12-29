// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { scrollToElement } from '@lcl/engine'
import { ChatToc } from './ChatToc'

vi.mock('@lcl/engine', () => ({ scrollToElement: vi.fn() }))
vi.mock('../i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

it('observes the scanned nodes, even when React replaces a heading with identical text and id', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const scroll = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const observe = vi.spyOn(IntersectionObserver.prototype, 'observe')
  const query = vi.spyOn(scroll, 'querySelector')
  try {
    const first = scroll.appendChild(document.createElement('h2'))
    first.id = 'session:1.2'
    first.dataset.tocLevel = '2'
    first.textContent = 'Heading'
    await act(async () => root.render(createElement(ChatToc, { containerRef: { current: scroll } })))
    expect(observe).toHaveBeenCalledWith(first)
    expect(query).not.toHaveBeenCalled()
    const replacement = first.cloneNode(true) as HTMLElement
    await act(async () => {
      first.replaceWith(replacement)
      await vi.waitFor(() => expect(observe.mock.calls.at(-1)?.[0]).toBe(replacement))
    })
    const row = host.querySelector('button')!
    await act(async () => row.click())
    expect(scrollToElement).toHaveBeenCalledWith(scroll, replacement, 16)
    replacement.remove()
    await act(async () => row.click())
    expect(scrollToElement).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    scroll.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

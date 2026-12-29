// @vitest-environment happy-dom
import React, { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MiniColumnHost } from './MiniColumnHost'
import { useWorkspace } from './singleColumnStore'
import type { ViewProps } from './types'
import { registerView, unregisterView } from './viewRegistry'

it('keeps Mini content on rename and refreshes it on parameter or plugin changes', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const previous = useWorkspace.getState()
  const type = 'mini-title-probe'
  const factory = vi.fn(({ params }: ViewProps) => String(params.item))
  const view = { type, displayName: 'Mini', factory }
  registerView(view)
  useWorkspace.setState({ activeMainId: 'one', mainLeaves: [{ id: 'one', type, title: 'A', loc: 'main', params: { item: 1 } }] })
  try {
    const direct = { view: { type }, mainView: { type: 'main-probe' } }
    await act(async () => root.render(createElement(MiniColumnHost, { buildDefault() {}, direct })))
    const leaf = useWorkspace.getState().getActiveLeaf()!
    expect(factory).toHaveBeenCalledTimes(1)
    await act(async () => leaf.setTitle('New name'))
    expect(useWorkspace.getState().mainLeaves[0].title).toBe('New name')
    expect(factory).toHaveBeenCalledTimes(1)
    await act(async () => leaf.setParams({ item: 2 }))
    expect(host.querySelector('.mini-panel-view')?.textContent).toBe('2')
    await act(async () => registerView({ ...view, factory: () => 'reloaded' }))
    expect(host.querySelector('.mini-panel-view')?.textContent).toBe('reloaded')
  } finally {
    await act(async () => root.unmount())
    unregisterView(type)
    useWorkspace.setState(previous, true)
    host.remove()
    vi.unstubAllGlobals()
  }
})

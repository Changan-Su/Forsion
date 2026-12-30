// @vitest-environment happy-dom
import React, { act, Profiler, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MiniColumnHost } from '@lcl/engine/MiniColumnHost'
import { useWorkspace } from '@lcl/engine/singleColumnStore'
import type { ViewProps } from '@lcl/engine/types'
import { unregisterView } from '@lcl/engine/viewRegistry'
import { setTanguChatViews } from '../amadeus/plugins/tanguSeam'
import { HostLocaleProvider } from '../i18n'
import { useApp } from '../stores/appStore'
import '../tangu/store/standalone'
import type { SessionRecord } from '../types'
import { registerMiniViews } from './miniViews'

vi.mock('../features/runtime', async original => ({ ...await original<object>(), miniFeatureAvailable: (id: string) => id === 'tangu' }))

it('commits a Mini selection with its title and refreshes other titles without redrawing chat', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const app = useApp.getState(), ws = useWorkspace.getState()
  const type = 'mini-tangu', direct = { view: { type }, mainView: { type: 'chat' } }
  const rendered = vi.fn()
  const commits: { title: string; body: string }[] = []
  const record = () => {
    commits.push({
      title: host.querySelector('.mini-card-picker')?.textContent ?? '',
      body: host.querySelector('.mini-tangu')?.textContent ?? '',
    })
  }
  function Chat({ leaf, params }: ViewProps) {
    rendered()
    useEffect(() => leaf.setTitle(String(params.sessionId)), [leaf, params.sessionId])
    return <span>{String(params.sessionId)}</span>
  }
  const sessions = ['A', 'B'].map(id => ({ id, title: id } as SessionRecord))
  useApp.setState({ sessions, activeId: 'A', setActiveId: id => useApp.setState({ activeId: id }) })
  useWorkspace.setState({ activeMainId: 'one', mainLeaves: [{ id: 'one', type, title: 'A', loc: 'main', params: { sessionId: 'A', followActive: false } }] })
  setTanguChatViews({ Chat, Preview: () => null })
  registerMiniViews()
  const picker = () => host.querySelector<HTMLButtonElement>('.mini-card-picker')!
  try {
    await act(async () => root.render(<HostLocaleProvider><Profiler id="mini" onRender={record}>
      <MiniColumnHost direct={direct} buildDefault={() => {}} />
    </Profiler></HostLocaleProvider>))
    await act(async () => picker().click())
    commits.length = 0
    await act(async () => Array.from(host.querySelectorAll<HTMLButtonElement>('.mini-card-row')).find(el => el.textContent === 'B')!.click())
    expect(host.querySelector('.mini-tangu')!.textContent).toBe('B')
    expect(picker().textContent).toBe('B')
    expect(useWorkspace.getState().mainLeaves[0].title).toBe('B')
    expect(commits.length).toBeGreaterThan(0)
    for (const commit of commits) expect(commit).toEqual({ title: 'B', body: 'B' })
    rendered.mockClear()
    await act(async () => useApp.setState({ sessions: [{ ...sessions[0], title: 'Renamed' }, sessions[1]] }))
    await act(async () => picker().click())
    expect(host.querySelector('.mini-card-popover-list')!.textContent).toContain('Renamed')
    expect(rendered).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    unregisterView(type)
    setTanguChatViews(null)
    useApp.setState(app, true)
    useWorkspace.setState(ws, true)
    host.remove()
    vi.unstubAllGlobals()
  }
})

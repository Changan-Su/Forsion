// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useApp } from '../stores/appStore'
import '../tangu/store/standalone'
import { setDraftField, useComposerDrafts } from './chat2/composerDrafts'
import { ChatView } from './ChatView'

const service = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('../services/agentRunService', async original => ({
  ...await original<typeof import('../services/agentRunService')>(),
  startRun: service.start, testConnection: async () => ({ ok: false, message: 'offline' }),
}))
vi.mock('../features/runtime', async original => ({
  ...await original<typeof import('../features/runtime')>(), desktopActivityAvailable: () => true,
}))

const initial = useApp.getState()
let root: Root, host: HTMLElement, accept: () => void, refuse: () => void
const leaf = { id: 'chat', type: 'chat', loc: 'main' as const, params: {}, setTitle() {}, setParams() {}, close() {} }

beforeEach(async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  service.start.mockReturnValueOnce(new Promise((resolve, reject) => {
    accept = () => resolve({ runId: 'run', userMessageId: 'user', assistantMessageId: 'answer' })
    refuse = () => reject(Object.assign(new Error('refused'), { status: 403 }))
  }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useApp.setState({ activeId: 's', connState: 'ok', sessionMode: 'chat', toast: vi.fn(), subscribeRun: vi.fn() })
  useComposerDrafts.setState({}, true)
  setDraftField('s', 'text', 'hello')
  await act(async () => { root.render(<ChatView leaf={leaf} params={{}} />) })
  await act(async () => { host.querySelector<HTMLButtonElement>('.t2c-send')!.click() })
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  useComposerDrafts.setState({}, true)
  useApp.setState(initial, true)
  vi.unstubAllGlobals()
})

it('shows a sent message before the receipt, with nothing to quote or link to until it has a real id', async () => {
  expect(service.start).toHaveBeenCalledOnce()
  expect(host.querySelector('.t2-userwrap')?.textContent).toContain('hello')
  expect(host.querySelector('.t2-asst[data-streaming]')).toBeTruthy()
  expect(host.querySelector('[id^="tocmsg-"], [data-activity-reference]')).toBeNull()
  await act(async () => { accept() })
  expect(host.querySelectorAll('.t2-userwrap')).toHaveLength(1)
  expect(host.querySelectorAll('.t2-asst')).toHaveLength(1)
  expect(host.querySelector('#tocmsg-user [data-activity-reference]')).toBeTruthy()
  expect(host.querySelector('#tocmsg-answer')).toBeTruthy()
  expect(useComposerDrafts.getState().s).toBeUndefined()
})

it('swaps the waiting rows for the failed message when the send is refused', async () => {
  await act(async () => { refuse() })
  expect(host.querySelectorAll('.t2-userwrap')).toHaveLength(1)
  expect(host.querySelector('.t2-userwrap--failed')?.textContent).toContain('hello')
  expect(host.querySelector('.t2-asst')).toBeNull()
})

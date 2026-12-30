// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ViewProps, ViewModesSpec } from '@lcl/engine'
import { VoiceCallBar, VoiceCallView } from './VoiceCallView'
import { claimCall, getCallPresence, getCallPresenceMode, postCallEvent, sessionCallMode, startCall, type CallState } from '../services/realtimeCall'
import { startCascadeCall } from '../services/cascadeCall'

vi.mock('../stores/appStore', () => ({
  useApp: Object.assign((pick: (s: unknown) => unknown) => pick({ agentDefs: [], configBySession: {}, sessions: [] }), {
    getState: () => ({ voiceRunParams: () => ({ modelId: 'm', agentConfig: {} }) }),
  }),
}))
vi.mock('../components/AgentAvatar', () => ({ AgentAvatar: () => null }))
vi.mock('../services/engine/targets', () => ({ homeTarget: () => ({ key: 'home' }) }))
vi.mock('../services/agentRunService', () => ({ AGENT_APP_ID: 'test' }))
vi.mock('../services/backendService', () => ({}))
vi.mock('../services/cascadeCall', () => ({ startCascadeCall: vi.fn() }))
vi.mock('../services/realtimeCall', async (load) => ({
  ...await load<typeof import('../services/realtimeCall')>(), startCall: vi.fn(),
}))
vi.mock('../i18n', async (load) => {
  const i18n = await load<typeof import('../i18n')>()
  return { ...i18n, useI18n: () => ({ t: i18n.translate }) }
})
vi.mock('@lcl/engine', () => ({
  ViewModeSwitch: ({ spec }: { spec: ViewModesSpec }) => <>{spec.modes.map((m) =>
    <button key={m.value} aria-checked={spec.value === m.value} disabled={m.disabled} onClick={() => spec.onChange(m.value)}>{m.label}</button>)}</>,
}))

const save = vi.fn(async () => ({}))
const run = { model_id: 'm', agent_config: {} }
const chat = { modelName: 'Selected', tts: { model: 'tts' }, asr: true }
const params = { sessionId: 's', run, model: 'realtime-model', chat }
let container: HTMLDivElement
let root: Root
const render = (extra = {}) => act(async () => {
  root.render(<VoiceCallView {...({ params: { ...params, ...extra } } as unknown as ViewProps)} />)
})
function connect(mode: 'realtime' | 'chat', extra: Partial<CallState> = {}) {
  const handle = claimCall({
    sessionId: 's', phase: 'listening', analyser: null, working: null, connectedAt: 1234, muted: true, mode, ...extra,
  }, () => handle.release(), { mic: async () => {}, speaker: async () => {}, run: vi.fn(), text: () => false })
  return handle
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('tangu', { setConfig: save })
  vi.stubGlobal('navigator', {})
  vi.clearAllMocks()
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('defaults to realtime and saves only an explicit change, carrying mute and duration', async () => {
  await render()
  expect(startCall).toHaveBeenCalledOnce()
  expect(startCascadeCall).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  act(() => { connect('realtime') })
  expect(getCallPresenceMode()).toBe('realtime')
  expect(sessionCallMode('s')).toBe('realtime')
  const buttons = container.querySelectorAll<HTMLButtonElement>('.vc-mode button')
  await act(async () => buttons[1].click())
  expect(save).toHaveBeenCalledExactlyOnceWith({ voiceCallMode: 'chat' })
  expect(startCascadeCall).toHaveBeenCalledWith(expect.objectContaining({ tts: chat.tts, muted: true, connectedAt: 1234, run }))
})

it('uses the saved chat mode, publishes presence, and displays the current sentence and model', async () => {
  await render({ mode: 'chat' })
  expect(startCascadeCall).toHaveBeenCalledOnce()
  expect(startCall).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  let call!: ReturnType<typeof connect>
  act(() => { call = connect('chat', { phase: 'speaking', line: 'Tool reply.' }) })
  expect(getCallPresence()).toBe('s')
  expect(getCallPresenceMode()).toBe('chat')
  expect(sessionCallMode('s')).toBe('chat')
  expect(sessionCallMode('other')).toBeNull()
  expect(container.querySelector('.vc-line')?.textContent).toBe('Tool reply.')
  expect(container.querySelector('.vc-status')?.textContent).toContain('Selected')
  act(() => {
    postCallEvent({ kind: 'run', sessionId: 's', run, modelName: 'Next' })
    call.own({ phase: 'thinking', line: null, waiting: true })
  })
  expect(container.querySelector('.vc-status')?.textContent).toContain('等你确认 · Next')
  expect(container.querySelector('.vc-line')).toBeNull()
  act(() => { call.own({ acting: true, waiting: false }) })
  expect(container.querySelector('.vc-status')?.textContent).toContain('正在做')
  act(() => { container.querySelector<HTMLButtonElement>('.vc-hangup')!.click() })
  expect(getCallPresence()).toBeNull()
  expect(sessionCallMode('s')).toBeNull()
})

it('keeps an unavailable saved mode selected without dialing another service', async () => {
  await render({ mode: 'chat', chat: { ...chat, asr: false } })
  expect(startCall).not.toHaveBeenCalled()
  expect(startCascadeCall).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(container.querySelector('.vc-mode [aria-checked="true"]')?.textContent).toBe('主模型')
  expect(container.querySelector('.vc-status')?.textContent).toContain('听写和朗读')
})

it('keeps the phone bar on realtime with no mode row', async () => {
  await act(async () => { root.render(<VoiceCallBar params={{ ...params, mode: 'chat' }} onClose={vi.fn()} />) })
  expect(startCall).toHaveBeenCalledOnce()
  expect(startCascadeCall).not.toHaveBeenCalled()
  expect(container.querySelector('.vc-mode')).toBeNull()
})

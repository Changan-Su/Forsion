// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HostLocaleProvider, setLocaleGlobal, translate } from '../i18n'
import { useChannels, type ChannelStatus } from '../stores/channelsStore'
import type { TanguDesktopConfig } from '../types'
import { ChannelsTab } from './ChannelsTab'

vi.mock('../stores/appStore', () => ({
  useApp: (select: (s: unknown) => unknown) => select({ agentDefs: [], modelsResp: null }),
}))
vi.mock('../services/backendService', () => ({}))
vi.mock('../services/engine/targets', () => ({}))

let root: Root
let host: HTMLElement
const original = useChannels.getState()
const channel: ChannelStatus = {
  kind: 'telegram', enabled: true, sessions: true, runtime: [], peerBound: false, connectedSessionId: null, accountId: null,
  workspace: '', agentSlug: '', modelId: '', imageModelId: '', ttsModelId: '', ttsVoice: '', approvalMode: 'auto-edit',
  credentials: { appId: '', appIdSet: false, appSecretSet: false, botTokenSet: false }, inboxForward: { enabled: false, senders: 'all' },
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  root = createRoot(host)
  useChannels.setState({ available: true, loaded: true, refresh: vi.fn(async () => {}) })
})
afterEach(() => {
  act(() => root.unmount())
  useChannels.setState(original, true)
  setLocaleGlobal('zh')
  vi.unstubAllGlobals()
})

function open(patch: Partial<ChannelStatus>) {
  useChannels.setState({ channels: [{ ...channel, ...patch }] })
  act(() => root.render(<HostLocaleProvider><ChannelsTab cfg={{} as TanguDesktopConfig} /></HostLocaleProvider>))
  act(() => host.querySelector<HTMLButtonElement>('.chan-head')!.click())
}

it.each(['zh', 'en'] as const)('shows the release hint below Connect until reconnection (%s)', (locale) => {
  setLocaleGlobal(locale)
  open({ groupReleased: true })
  const row = host.querySelector('.chan-row > button')!.parentElement!
  expect(row.textContent).toContain(translate('channels.connect'))
  expect(row.nextElementSibling?.classList.contains('hint')).toBe(true)
  expect(row.nextElementSibling?.textContent).toBe(translate('channels.groupReleased'))
  act(() => useChannels.setState({ channels: [{ ...channel, groupReleased: true, connectedSessionId: 'session' }] }))
  expect(host.textContent).not.toContain(translate('channels.groupReleased'))
  expect(row.textContent).toContain(locale === 'zh' ? '私聊机器人' : 'direct message')
})

it('keeps the release hint hidden with an older engine', () => {
  open({})
  expect(host.textContent).not.toContain(translate('channels.groupReleased'))
})

it.each(['wechat', 'chat'])('keeps the neutral waiting message for %s', (kind) => {
  const plugin = kind === 'chat' ? { name: { zh: '聊天', en: 'Chat' }, hint: null, fields: [], multiPeer: true } : undefined
  open({ kind, plugin, connectedSessionId: 'session' })
  expect(host.textContent).toContain(translate('channels.waitingContact'))
  expect(host.textContent).not.toContain(translate('channels.waitingPeer'))
})

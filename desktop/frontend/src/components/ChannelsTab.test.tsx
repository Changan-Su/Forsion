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
const request = vi.hoisted(() => vi.fn())
vi.mock('../services/backendService', () => ({ request }))
vi.mock('../services/engine/targets', () => ({ homeTarget: () => ({ key: 'home' }) }))

let root: Root
let host: HTMLElement
const original = useChannels.getState()
const channel: ChannelStatus = {
  kind: 'telegram', enabled: true, sessions: true, runtime: [], peerBound: false, connectedSessionId: null, accountId: null,
  workspace: '', agentSlug: '', modelId: '', imageModelId: '', ttsModelId: '', ttsVoice: '', approvalMode: 'auto-edit',
  credentials: { appId: '', appIdSet: false, appSecretSet: false, botTokenSet: false }, inboxForward: { enabled: false, senders: 'all' },
}

beforeEach(() => {
  request.mockReset().mockRejectedValue({ status: 404 })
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

async function showNotice() {
  const plugin = { name: { zh: '聊天', en: 'Chat' }, hint: null, fields: [], multiPeer: true }
  useChannels.setState({ channels: [channel, { ...channel, kind: 'qq', enabled: false }, { ...channel, kind: 'chat', plugin }] })
  await act(async () => root.render(<HostLocaleProvider><ChannelsTab cfg={{} as TanguDesktopConfig} /></HostLocaleProvider>))
}

it('omits the section and stops probing an older engine across list refreshes', async () => {
  await showNotice()
  await act(async () => { useChannels.setState({ channels: [channel] }) })
  expect(host.textContent).not.toContain(translate('channels.notice.title'))
  expect(request).toHaveBeenCalledTimes(1)
})

it.each(['zh', 'en'] as const)('shows the notice before cards and saves only the changed field (%s)', async locale => {
  setLocaleGlobal(locale)
  const current = { enabled: true, channel: 'auto', available: false, reason: 'expired' }
  request.mockImplementation(async (_target, _path, init) => {
    if (init) Object.assign(current, JSON.parse(init.body), { reason: 'selected' })
    return { ...current }
  })
  await showNotice()
  const checkbox = host.querySelector<HTMLInputElement>('.check-row input')!
  const select = host.querySelector<HTMLSelectElement>('#owner-notice-target')!
  expect(host.textContent!.indexOf(translate('channels.notice.title'))).toBeLessThan(host.textContent!.indexOf(translate('channels.intro')))
  expect(checkbox.checked).toBe(true)
  expect([...select.options].map(o => o.value)).toEqual(['auto', 'telegram'])
  expect(host.textContent).toContain(translate('channels.notice.expired'))
  await act(async () => { select.value = 'telegram'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(host.textContent).toContain(translate('channels.notice.selected'))
  await act(async () => checkbox.click())
  expect(host.querySelector('#owner-notice-target')).toBeNull()
  expect(request.mock.calls.flatMap(([, , opts]) => opts ? [JSON.parse(opts.body)] : [])).toEqual([{ channel: 'telegram' }, { enabled: false }])
})

it('keeps an unavailable explicit selection when saving fails', async () => {
  request.mockImplementation(async (_target, _path, opts) => {
    if (opts) throw new Error('unreadable')
    return { enabled: true, channel: 'qq', available: false, reason: 'selected' }
  })
  await showNotice()
  await act(async () => host.querySelector<HTMLInputElement>('.check-row input')!.click())
  expect(host.querySelector<HTMLSelectElement>('select')!.value).toBe('qq')
  expect(host.querySelector('[role=alert]')!.textContent).toBe(translate('channels.notice.failed'))
})

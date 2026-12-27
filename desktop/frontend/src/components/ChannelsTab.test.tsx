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
const newChannelPairing = vi.hoisted(() => vi.fn())
vi.mock('../services/backendService', () => ({ request, newChannelPairing }))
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
  newChannelPairing.mockReset()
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function open(patch: Partial<ChannelStatus>) {
  useChannels.setState({ channels: [{ ...channel, ...patch }] })
  act(() => root.render(<HostLocaleProvider><ChannelsTab cfg={{} as TanguDesktopConfig} /></HostLocaleProvider>))
  act(() => host.querySelector<HTMLButtonElement>('.chan-head')!.click())
}

it.each(['zh', 'en'] as const)('shows the release hint below Connect until reconnection (%s)', (locale) => {
  setLocaleGlobal(locale)
  open({ groupReleased: true, paired: false, pairingSupported: true })
  const row = host.querySelector('.chan-row > button')!.parentElement!
  expect(row.textContent).toContain(translate('channels.connect'))
  expect(row.nextElementSibling?.classList.contains('hint')).toBe(true)
  expect(row.nextElementSibling?.textContent).toBe(translate('channels.groupReleased'))
  act(() => useChannels.setState({ channels: [{ ...channel, groupReleased: true, connectedSessionId: 'session' }] }))
  expect(host.textContent).not.toContain(translate('channels.groupReleased'))
  expect(row.textContent).toContain(translate('channels.waitingPeerLegacy'))
  expect(host.textContent).not.toContain(translate('channels.newCode'))
  expect(newChannelPairing).not.toHaveBeenCalled()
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
  expect(host.textContent!.indexOf(translate('channels.intro'))).toBeLessThan(host.textContent!.indexOf(translate('channels.notice.title')))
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

it.each(['zh', 'en'] as const)('shows agent message controls and saves a channel selection (%s)', async locale => {
  setLocaleGlobal(locale)
  const notice = { enabled: true, channel: 'auto', available: false, reason: 'expired' }
  const agent = {
    enabled: true,
    channels: [
      { kind: 'telegram', selected: true, hours: 24, name: { zh: 'Telegram', en: 'Telegram' } },
      { kind: 'qq', selected: false, name: { zh: 'QQ', en: 'QQ' } },
    ],
  }
  request.mockImplementation(async (_target, path, opts) => {
    if (path.endsWith('/owner-notice')) return notice
    if (opts) {
      const patch = JSON.parse(opts.body)
      if (patch.channels?.qq !== undefined) agent.channels[1].selected = patch.channels.qq
      return agent
    }
    return agent
  })
  await showNotice()
  act(() => useChannels.setState({ channels: [channel, { ...channel, kind: 'qq', enabled: true }] }))
  await act(async () => root.render(<HostLocaleProvider><ChannelsTab cfg={{} as TanguDesktopConfig} /></HostLocaleProvider>))
  expect(host.querySelector('[data-setting-anchor="agent-messages"]')).toBeTruthy()
  expect(host.textContent).toContain(translate('channels.agentMessages.description'))
  expect(host.textContent).toContain(translate('channels.agentMessages.window', { names: 'Telegram', hours: '24' }))
  const qq = [...host.querySelectorAll<HTMLButtonElement>('.chan-chip')].find(b => b.textContent === 'QQ')!
  await act(async () => qq.click())
  expect(agent.channels[1].selected).toBe(true)
  expect(request.mock.calls.some(([, path, opts]) => path.endsWith('/agent-messages') && opts && JSON.parse(opts.body).channels.qq === true)).toBe(true)
})

const unpaired = { ...channel, connectedSessionId: 'session', pairingSupported: true, paired: false }
const button = (key: string) => [...host.querySelectorAll('button')].find(b => b.textContent === translate(key))

it.each(['zh', 'en'] as const)('keeps legacy chat usable, shows a selectable code on demand and stops polling on expiry (%s)', async locale => {
  vi.useFakeTimers()
  setLocaleGlobal(locale)
  newChannelPairing.mockResolvedValueOnce({ code: '012345', expiresAt: Date.now() + 5000 })
    .mockResolvedValueOnce({ code: '123456', expiresAt: Date.now() + 600000 })
  open({ ...unpaired, peerBound: true })
  expect(host.textContent).toContain(translate('channels.pairingLegacy'))
  expect(newChannelPairing).not.toHaveBeenCalled()
  await act(async () => button('channels.pair')!.click())
  expect(host.textContent).toContain(translate('channels.waitingPeer', { code: '012 345' }))
  expect(host.textContent).not.toContain(translate('channels.pairingLegacy'))
  const digits = [...host.querySelectorAll('span')].find(span => span.textContent === '012 345')!
  expect(digits.style.userSelect).toBe('all')
  expect(digits.style.fontFamily).toContain('mono')
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(host.textContent).toContain(translate('channels.pairingExpired'))
  expect(host.textContent).not.toContain('012 345')
  const refresh = useChannels.getState().refresh
  expect(refresh).toHaveBeenCalledTimes(2)
  await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
  expect(refresh).toHaveBeenCalledTimes(2)
  await act(async () => button('channels.newCode')!.click())
  expect(host.textContent).toContain('123 456')
})

it('reuses the code returned on connect and removes it after the first successful status poll', async () => {
  vi.useFakeTimers()
  useChannels.setState({ connect: async () => {
    useChannels.setState({ channels: [unpaired] })
    return { label: 'Chat', sessionId: 'session', pairing: { code: '483920', expiresAt: Date.now() + 600000 } }
  } })
  open({ paired: false, pairingSupported: true })
  await act(async () => button('channels.connect')!.click())
  expect(host.textContent).toContain('483 920')
  expect(newChannelPairing).not.toHaveBeenCalled()
  const refresh = vi.fn(async () => { useChannels.setState({ channels: [{ ...unpaired, peerBound: true, paired: true }] }) })
  useChannels.setState({ refresh })
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(host.textContent).not.toContain('483 920')
  expect(button('channels.newCode')).toBeUndefined()
  await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
  expect(refresh).toHaveBeenCalledOnce()
})

it('requests one code when reopening an unclaimed channel and stops polling when collapsed', async () => {
  vi.useFakeTimers()
  newChannelPairing.mockResolvedValue({ code: '483920', expiresAt: Date.now() + 600000 })
  open(unpaired)
  await act(async () => {})
  expect(newChannelPairing).toHaveBeenCalledExactlyOnceWith({ key: 'home' }, 'telegram')
  expect(host.textContent).toContain('483 920')
  act(() => host.querySelector<HTMLButtonElement>('.chan-head')!.click())
  await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
  expect(useChannels.getState().refresh).toHaveBeenCalledOnce()
  act(() => host.querySelector<HTMLButtonElement>('.chan-head')!.click())
  expect(newChannelPairing).toHaveBeenCalledOnce()
})

it('retires a code that the engine no longer accepts and recovers from a stale status', async () => {
  vi.useFakeTimers()
  const expiresAt = Date.now() + 600000
  newChannelPairing.mockResolvedValue({ code: '483920', expiresAt })
  const live = (pairingExpiresAt: number | null) => useChannels.setState({ channels: [{ ...unpaired, pairingExpiresAt }] })
  open({ ...unpaired, pairingExpiresAt: null })
  useChannels.setState({ refresh: async () => live(expiresAt) })
  await act(async () => {})
  expect(host.textContent).toContain('483 920')
  act(() => live(null))
  expect(host.textContent).toContain(translate('channels.pairingExpired'))
  expect(host.textContent).not.toContain('483 920')
  // A status requested before the code was issued can arrive late. The next poll must bring the code back.
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(host.textContent).toContain('483 920')
  act(() => live(expiresAt + 1))
  expect(host.textContent).toContain(translate('channels.pairingExpired'))
})

it.each([{ paired: true }, { paired: undefined }, { pairingSupported: false }])('hides pairing actions for %j', patch => {
  open({ ...unpaired, peerBound: true, ...patch })
  expect(button('channels.pair')).toBeUndefined()
  expect(button('channels.newCode')).toBeUndefined()
  expect(newChannelPairing).not.toHaveBeenCalled()
})
